import os
import pathlib
import subprocess
import unittest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
GATE = ROOT / "scripts" / "desktop_gate.sh"
WORKFLOW = yaml.safe_load((ROOT / ".github" / "workflows" / "desktop.yml").read_text(encoding="utf-8"))
RELEASE = yaml.safe_load((ROOT / ".github" / "workflows" / "desktop-release.yml").read_text(encoding="utf-8"))
OK = dict(CHANGES="success", SHELL_FILTER="false", SHELL_RESULT="skipped", STAGED_FILTER="false", STAGED_RESULT="skipped",
          DEPENDENCIES_RESULT="success")


def gate(**over):
    env = {**os.environ, **OK, **over}
    return subprocess.run([str(GATE)], env=env, capture_output=True, text=True).returncode


class DesktopGateTest(unittest.TestCase):
    def test_nothing_to_run_passes(self):
        self.assertEqual(gate(), 0)

    def test_a_package_change_runs_the_staged_job(self):
        self.assertEqual(gate(STAGED_FILTER="true", STAGED_RESULT="success"), 0)

    def test_a_job_that_should_run_must_succeed(self):
        for result in ("skipped", "failure", "cancelled", ""):
            self.assertNotEqual(gate(SHELL_FILTER="true", SHELL_RESULT=result), 0, result)
            self.assertNotEqual(gate(STAGED_FILTER="true", STAGED_RESULT=result), 0, result)

    def test_a_job_that_should_not_run_must_be_skipped(self):
        for result in ("success", "failure", "cancelled", ""):
            self.assertNotEqual(gate(SHELL_RESULT=result), 0, result)
            self.assertNotEqual(gate(STAGED_RESULT=result), 0, result)

    def test_a_missing_or_malformed_filter_fails(self):
        for f in ("", "True", "yes"):
            for name in ("SHELL_FILTER", "STAGED_FILTER"):
                self.assertNotEqual(gate(**{name: f}), 0, f"{name}={f!r}")

    def test_change_detection_and_dependencies_must_succeed(self):
        for result in ("failure", "skipped", "cancelled", ""):
            self.assertNotEqual(gate(CHANGES=result), 0, result)
            self.assertNotEqual(gate(DEPENDENCIES_RESULT=result), 0, result)


class DesktopWorkflowStructureTest(unittest.TestCase):
    jobs = WORKFLOW["jobs"]

    def test_the_gate_keeps_its_name_always_reports_and_needs_every_pull_request_job(self):
        gate_job = self.jobs["desktop-gate"]
        self.assertEqual(gate_job["name"], "${{ github.event_name == 'pull_request' && 'Desktop Gate' || 'No gate (manual run)' }}")
        self.assertEqual(gate_job["if"], "${{ always() && github.event_name == 'pull_request' }}")
        self.assertEqual(set(gate_job["needs"]), set(self.jobs) - {"desktop-gate", "packaged-app"})

    def test_no_trigger_path_filter_and_no_job_may_fail_silently(self):
        pull = WORKFLOW.get("on", WORKFLOW.get(True))["pull_request"]
        self.assertNotIn("paths", pull)
        self.assertNotIn("paths-ignore", pull)
        for name, job in self.jobs.items():
            self.assertNotIn("continue-on-error", job, name)
            for step in job.get("steps", []):
                self.assertNotIn("continue-on-error", step, name)

    def test_the_staged_job_runs_on_its_own_output(self):
        self.assertIn("outputs.staged == 'true'", self.jobs["staged-package"]["if"])

    def test_the_packaged_app_is_started_by_hand_only_and_still_checked_before_a_macos_release(self):
        self.assertIn("workflow_dispatch", WORKFLOW.get("on", WORKFLOW.get(True)))
        job = self.jobs["packaged-app"]
        self.assertEqual(job["if"], "${{ github.event_name == 'workflow_dispatch' }}")
        self.assertNotIn("needs", job)  # the other jobs are skipped on a manual run
        by_hand = "\n".join(s.get("run", "") for s in job["steps"])
        release = "\n".join(s.get("run", "") for s in RELEASE["jobs"]["package"]["steps"])
        for command in ("notices.test.mjs", "npm run smoke", "npm run package:journeys", "npm run test:desktop"):
            self.assertIn(command, by_hand)
            self.assertIn(command, release)

    def test_the_staged_job_checks_the_real_staged_notices(self):
        notices = [s for s in self.jobs["staged-package"]["steps"] if "notices.test.mjs" in s.get("run", "")]
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]["env"]["CHESSPROBE_REQUIRE_STAGED"], "1")
        self.assertNotIn("if", notices[0])

    def test_the_staged_job_builds_the_shell_before_the_notices_test_and_is_bounded(self):
        job = self.jobs["staged-package"]
        runs = [s.get("run", "") for s in job["steps"]]
        build = next(i for i, r in enumerate(runs) if "npm run build" in r and "npm run backend" in r)
        notices = next(i for i, r in enumerate(runs) if "notices.test.mjs" in r)
        self.assertLess(build, notices)  # notices.test.mjs imports the compiled desktop/dist
        self.assertIn("timeout-minutes", job)

    def test_the_tier_tests_run_before_the_tiers_are_used(self):
        steps = self.jobs["changes"]["steps"]
        runs = [s.get("run", "") for s in steps]
        tests = next(i for i, r in enumerate(runs) if "ci-tiers.test.mjs" in r)
        tiers = next(i for i, s in enumerate(steps) if s.get("id") == "tiers")
        self.assertLess(tests, tiers)

    def test_change_detection_diffs_the_merge_commit(self):
        steps = self.jobs["changes"]["steps"]
        self.assertEqual(steps[0]["with"]["fetch-depth"], 2)

    def test_release_installers_still_need_the_sources_and_the_pull_request_run_builds_none(self):
        self.assertIn("sources", RELEASE["jobs"]["package"]["needs"])
        for name, job in WORKFLOW["jobs"].items():
            for step in job.get("steps", []):
                self.assertNotRegex(step.get("run", ""), r"npm run package(?!:)", f"{name}: installers belong to the release workflow")


if __name__ == "__main__":
    unittest.main()
