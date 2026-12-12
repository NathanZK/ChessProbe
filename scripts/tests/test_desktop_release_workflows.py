import json
import pathlib
import unittest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
LOCK = json.loads((ROOT / "desktop" / "jdk.lock.json").read_text(encoding="utf-8"))


def load(name):
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


def steps(workflow):
    return [s for job in workflow["jobs"].values() for s in job.get("steps", [])]


class DesktopReleaseWorkflowTest(unittest.TestCase):
    def test_every_setup_java_step_uses_the_pinned_jdk_build(self):
        for name in ("desktop.yml", "desktop-release.yml"):
            java = [s for s in steps(load(name)) if s.get("uses", "").startswith("actions/setup-java@")]
            self.assertTrue(java, name)
            for step in java:
                # actions/setup-java matches a version with a build exactly, against the semver Adoptium reports (21.0.11+10 is 21.0.11+10.0.LTS).
                self.assertEqual(str(step["with"]["java-version"]), LOCK["setupJava"], f"{name} must build with the pinned JDK")
                self.assertEqual(step["with"]["distribution"], "temurin")

    def test_the_setup_java_version_is_the_semver_of_the_pinned_build(self):
        # Adoptium reports the release jdk-21.0.11+10 as the semver 21.0.11+10.0.LTS (checked against its API); IMPLEMENTOR_VERSION says Temurin-21.0.11+10.
        self.assertEqual(LOCK["setupJava"], f"{LOCK['build']}.0.LTS")

    def test_the_installers_are_not_built_unless_the_sources_were_collected(self):
        needs = load("desktop-release.yml")["jobs"]["package"]["needs"]
        self.assertIn("sources", needs)

    def test_the_release_workflow_collects_the_sources_and_publishes_nothing(self):
        workflow = load("desktop-release.yml")
        job = workflow["jobs"]["sources"]
        self.assertIn("guard", job["needs"] if isinstance(job["needs"], list) else [job["needs"]])
        self.assertTrue(any("node scripts/release-sources.mjs" in s.get("run", "") for s in job["steps"]))
        upload = next(s for s in job["steps"] if s.get("uses", "").startswith("actions/upload-artifact@"))
        self.assertTrue(upload["with"]["name"].endswith("-sources"))
        # The workflow only checks out, builds, tests and uploads run artifacts: no step may create a release or publish.
        allowed = {"actions/checkout", "actions/setup-node", "actions/setup-java", "actions/upload-artifact"}
        for step in steps(workflow):
            if "uses" in step:
                self.assertIn(step["uses"].split("@")[0], allowed, f"{step.get('name')}: the release workflow deliberately uses no other actions (see its header); extend the allow-list only after reviewing the new action")
            for word in ("gh release", "docker push", "npm publish", "gh api"):
                self.assertNotIn(word, step.get("run", ""), step.get("name"))


if __name__ == "__main__":
    unittest.main()
