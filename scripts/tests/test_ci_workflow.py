import pathlib
import unittest
import yaml

REPOSITORY_ROOT = pathlib.Path(__file__).resolve().parents[2]
WORKFLOW_PATH = REPOSITORY_ROOT / ".github" / "workflows" / "ci.yml"


class CiWorkflowStructureTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw_content = WORKFLOW_PATH.read_text(encoding="utf-8")
        cls.workflow = yaml.safe_load(cls.raw_content)

    def test_workflow_triggers_and_permissions(self):
        # Ensure 'on' key is present as string and not parsed as boolean True
        self.assertIn("'on':", self.raw_content)
        triggers = self.workflow.get("on") or self.workflow.get(True)
        self.assertIsInstance(triggers, dict, "Expected triggers mapping under 'on'")
        self.assertIn("pull_request", triggers)
        self.assertIn("push", triggers)
        self.assertEqual(triggers["pull_request"]["branches"], ["main", "desktop/local-application"])
        self.assertEqual(triggers["push"]["branches"], ["main"])

        # Least-privilege permissions
        self.assertEqual(self.workflow.get("permissions"), {"contents": "read"})

    def test_job_graph_dependency_integrity(self):
        jobs = self.workflow.get("jobs", {})
        self.assertIn("changes", jobs)
        self.assertIn("backend-lint", jobs)
        self.assertIn("build", jobs)
        self.assertIn("frontend", jobs)
        self.assertIn("docker", jobs)
        self.assertIn("ci-gate", jobs)

        # Ensure all 'needs' targets exist in jobs
        for job_id, job_def in jobs.items():
            needs = job_def.get("needs", [])
            if isinstance(needs, str):
                needs = [needs]
            for dep in needs:
                self.assertIn(dep, jobs, f"Job '{job_id}' depends on non-existent job '{dep}'")

    def test_docker_conditional_build_precondition(self):
        jobs = self.workflow.get("jobs", {})
        docker_job = jobs.get("docker", {})
        docker_if = docker_job.get("if", "")

        self.assertIn("always()", docker_if)
        self.assertIn("needs.changes.result == 'success'", docker_if)
        self.assertIn("needs.changes.outputs.docker == 'true'", docker_if)
        self.assertIn(
            "needs.changes.outputs.backend == 'true' && needs.build.result == 'success' "
            "&& needs.backend-lint.result == 'success'",
            docker_if,
        )
        self.assertIn(
            "needs.changes.outputs.backend == 'false' && needs.build.result == 'skipped' "
            "&& needs.backend-lint.result == 'skipped'",
            docker_if,
        )

        docker_steps = docker_job.get("steps", [])
        build_step = next(s for s in docker_steps if "docker/build-push-action" in s.get("uses", ""))
        build_with = build_step.get("with", {})
        # The repository root, so the image can carry /licenses (generated from licenses/ and LICENSE).
        self.assertEqual(build_with.get("context"), ".")
        self.assertEqual(build_with.get("file"), "backend/Dockerfile")
        self.assertIn("VCS_REF=${{ github.sha }}", build_with.get("build-args", ""))
        self.assertEqual(build_with.get("tags"), "chessprobe-backend:test")
        self.assertTrue(build_with.get("load"))
        self.assertIn("type=gha", build_with.get("cache-from", ""))
        self.assertIn("type=gha", build_with.get("cache-to", ""))

    def test_docker_job_runs_the_shared_smoke_script_and_the_inventory_checks(self):
        steps = self.workflow["jobs"]["docker"]["steps"]
        smoke = next(s for s in steps if s.get("name") == "Smoke check the image")
        self.assertIn("scripts/smoke-image.sh chessprobe-backend:test", smoke["run"])
        script = (REPOSITORY_ROOT / "scripts" / "smoke-image.sh").read_text(encoding="utf-8")
        self.assertIn("set -eo pipefail", script)
        self.assertNotIn("|| true", script)
        for needle in ("/licenses", "THIRD-PARTY-NOTICES.md", "nn-1a298aa575a0.nnue", "org.opencontainers.image.revision", "uciok", "readyok", "multipv 5", "^bestmove "):
            self.assertIn(needle, script)
        self.assertTrue(any("licenses/test/docker.test.mjs" in s.get("run", "") for s in steps))
        alpine = next(s for s in steps if "Alpine inventory" in s.get("name", ""))
        self.assertIn("CHESSPROBE_REQUIRE_ALPINE=1", alpine["run"])
        self.assertIn("/lib/apk/db/installed", alpine["run"])
        self.assertIn("licenses/test/alpine.test.mjs", alpine["run"])
        self.assertIn("set -eo pipefail", alpine["run"])

    def test_the_docker_job_never_publishes(self):
        steps = self.workflow["jobs"]["docker"]["steps"]
        for step in steps:
            self.assertNotIn("docker push", step.get("run", ""), step.get("name"))
            self.assertNotIn("docker/login-action", step.get("uses", ""), step.get("name"))
            self.assertNotIn("secrets.", str(step), step.get("name"))
        build = next(s for s in steps if "docker/build-push-action" in s.get("uses", ""))
        self.assertEqual(build["with"].get("load"), True)
        self.assertNotIn("push", build["with"])
        # Building and smoke-testing the image never depends on the switch.
        for step in steps:
            self.assertNotIn("DOCKER_PUBLISH_ENABLED == 'true'", step.get("if", ""), step.get("name"))
        summary = next(s for s in steps if s.get("name") == "Say why the image is not published")
        self.assertEqual(summary["env"], {"DOCKER_PUBLISH_ENABLED": "${{ vars.DOCKER_PUBLISH_ENABLED }}"})
        self.assertNotIn("vars.", summary["run"], "the variable reaches the shell only through the environment")

    def test_publishing_is_a_separate_protected_main_only_job_that_is_paused_unless_enabled(self):
        jobs = self.workflow["jobs"]
        publish = jobs["publish"]
        # Separate, behind the docker job, and in a reviewer-protected environment (#1018 criterion 5).
        self.assertEqual(publish["environment"], "docker-hub")
        self.assertIn("docker", publish["needs"])
        self.assertEqual(
            publish["if"],
            "${{ !github.event.repository.fork && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.DOCKER_PUBLISH_ENABLED == 'true' && needs.docker.result == 'success' }}",
        )
        self.assertEqual(publish["permissions"], {"contents": "read", "actions": "read"})
        steps = publish["steps"]
        login = [s for s in steps if "docker/login-action" in s.get("uses", "")]
        self.assertEqual(len(login), 1)
        self.assertEqual(login[0]["with"], {"username": "${{ secrets.DOCKERHUB_USERNAME }}", "password": "${{ secrets.DOCKERHUB_TOKEN }}"})
        build = next(s for s in steps if s.get("name") == "Build the backend image")
        self.assertEqual(build["with"]["platforms"], "linux/arm64", "the published image is arm64 only")
        self.assertIs(build["with"]["load"], True)
        self.assertNotIn("push", build["with"])
        self.assertNotIn("cache-to", build["with"], "the publish job only reads the cache of the docker job")
        push = next(s for s in steps if s.get("name") == "Push the tested image")
        self.assertEqual(push["run"].count("docker push"), 1)
        self.assertIn("chessprobe-backend:publish", push["run"])
        self.assertIn("sha-${{ github.sha }}", push["run"])
        self.assertEqual(publish["concurrency"], {"group": "docker-hub-publish", "cancel-in-progress": False})
        for step in steps:
            self.assertNotIn("continue-on-error", step, step.get("name"))
            self.assertNotIn("if", step, f"{step.get('name')}: no step of the publish job may be conditional")
        self.assertIn("deployment-branch-policies", steps[next(i for i, s in enumerate(steps) if "requires a reviewer" in s.get("name", ""))]["run"])
        # The protection of the environment is checked before the login, and the image passes the shared smoke checks before the push.
        names = [s.get("name", "") for s in steps]
        check = next(i for i, n in enumerate(names) if "requires a reviewer" in n)
        self.assertIn("required_reviewers", steps[check]["run"])
        self.assertIn("set -eo pipefail", steps[check]["run"])
        loginIndex = steps.index(login[0])
        smokeIndex = next(i for i, n in enumerate(names) if "before it is pushed" in n)
        pushIndex = steps.index(push)
        self.assertLess(check, loginIndex)
        self.assertLess(loginIndex, smokeIndex)
        self.assertLess(smokeIndex, pushIndex)
        self.assertIn("scripts/smoke-image.sh chessprobe-backend:publish", steps[smokeIndex]["run"])
        # Nothing but the publish job pushes, logs in or reads the registry credential.
        self.assertEqual(self.raw_content.count("docker/login-action"), 1)
        self.assertEqual(self.raw_content.count("secrets.DOCKERHUB_TOKEN"), 1)
        self.assertEqual(self.raw_content.count("docker push"), 1, "the one push is in the publish job")
        self.assertEqual(self.raw_content.count("push: true"), 0)
        for name, job in jobs.items():
            if name != "publish":
                self.assertNotIn("environment", job, name)
                self.assertNotIn("secrets.", str(job.get("steps", [])), name)
        # No other spelling of a registry push or permission to write packages.
        for forbidden in ("docker image push", "--push", "type=registry", "packages: write", "ghcr.io"):
            self.assertNotIn(forbidden, self.raw_content, forbidden)
        for job in jobs.values():
            self.assertNotIn("packages", job.get("permissions", {}), "no job may write packages")

    def test_the_publish_job_is_not_part_of_the_ci_gate(self):
        gate = self.workflow["jobs"]["ci-gate"]
        self.assertNotIn("publish", gate["needs"], "a run waiting for the reviewer's approval must not hold the gate")

    def test_workflow_tests_are_wired_into_ci(self):
        job = self.workflow["jobs"]["workflow-tests"]
        self.assertNotIn("if", job, "must run on every pull request and push to main so workflow changes are always validated")
        self.assertNotIn("needs", job)
        uses = [s.get("uses", "") for s in job["steps"]]
        self.assertTrue(any(u.startswith("actions/checkout@") for u in uses))
        self.assertTrue(any(u.startswith("actions/setup-python@") for u in uses))
        runs = " ".join(s.get("run", "") for s in job["steps"])
        self.assertIn("PyYAML", runs, "the tests import yaml")
        # Discovery of the whole directory, so every present and future test file in scripts/tests runs.
        self.assertIn("python -m unittest discover -s scripts/tests -t .", runs)
        tests_dir = WORKFLOW_PATH.parents[2] / "scripts" / "tests"
        self.assertTrue(any(p.name.startswith("test_") for p in tests_dir.glob("*.py")))
        for name in ("test_ci_workflow.py", "test_docs_workflow.py", "test_ci_gate.py"):
            self.assertTrue((tests_dir / name).is_file(), name)
        self.assertTrue((tests_dir / "__init__.py").is_file(), "discovery with -t . needs the package marker")
        # The workflow has no path filters, so a change to any workflow or test file triggers it.
        triggers = self.workflow.get("on") or self.workflow.get(True)
        self.assertNotIn("paths", triggers["pull_request"])
        self.assertNotIn("paths", triggers["push"])

    def test_ci_gate_job_configuration(self):
        jobs = self.workflow.get("jobs", {})
        gate = jobs.get("ci-gate", {})

        self.assertEqual(gate.get("name"), "CI Gate")
        self.assertEqual(gate.get("if"), "always()")
        self.assertEqual(gate.get("timeout-minutes"), 5)

        expected_needs = {"changes", "backend-lint", "build", "frontend", "docker", "workflow-tests"}
        actual_needs = set(gate.get("needs", []))
        self.assertEqual(expected_needs, actual_needs)

        steps = gate.get("steps", [])
        self.assertTrue(len(steps) >= 2)
        gate_steps = [s for s in steps if "./scripts/ci_gate.sh" in s.get("run", "")]
        self.assertEqual(len(gate_steps), 1, "Expected exactly one step running ./scripts/ci_gate.sh")
        step = gate_steps[0]
        env = step.get("env", {})
        self.assertIn("CHANGES_RESULT", env)
        self.assertIn("BACKEND_FILTER", env)
        self.assertIn("BACKEND_RESULT", env)
        self.assertIn("BACKEND_LINT_RESULT", env)
        self.assertIn("FRONTEND_FILTER", env)
        self.assertIn("FRONTEND_RESULT", env)
        self.assertIn("DOCKER_FILTER", env)
        self.assertIn("DOCKER_RESULT", env)
        self.assertEqual(env.get("WORKFLOW_TESTS_RESULT"), "${{ needs.workflow-tests.result }}")

    def test_a_push_to_main_has_its_own_concurrency_group_so_a_run_waiting_for_the_reviewer_blocks_nothing(self):
        group = self.workflow["concurrency"]["group"]
        self.assertIn("github.event_name == 'push' && github.sha", group)
        self.assertIn("github.ref", group)

    def test_concurrency_cancels_superseded_pull_request_runs_only(self):
        concurrency = self.workflow.get("concurrency", {})
        self.assertEqual(concurrency.get("cancel-in-progress"), "${{ github.event_name == 'pull_request' }}")

    def test_backend_lint_and_test_jobs_split_and_cached(self):
        jobs = self.workflow.get("jobs", {})
        expected_runs = {
            "backend-lint": ["./gradlew ktlintCheck", "./gradlew detektMain detektTest"],
            "build": ["./gradlew test", "./gradlew sqliteTest"],
        }
        for job_id, runs_expected in expected_runs.items():
            job = jobs.get(job_id, {})
            self.assertEqual(job.get("needs"), "changes")
            self.assertEqual(job.get("if"), "${{ needs.changes.outputs.backend == 'true' }}")
            self.assertEqual(job.get("defaults", {}).get("run", {}).get("working-directory"), "backend")
            steps = job.get("steps", [])
            runs = [s.get("run") for s in steps if s.get("run")]
            self.assertEqual(runs, runs_expected)
            uses = [s.get("uses", "") for s in steps]
            self.assertTrue(any(u.startswith("gradle/actions/setup-gradle@") for u in uses))

    def test_backend_path_filter(self):
        jobs = self.workflow.get("jobs", {})

        changes_job = jobs.get("changes", {})
        steps = changes_job.get("steps", [])
        filter_step = next(s for s in steps if s.get("id") == "filter")
        filters_str = filter_step.get("with", {}).get("filters", "")
        self.assertIn("backend/**", filters_str)


class DependencySubmissionWorkflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow_path = REPOSITORY_ROOT / ".github" / "workflows" / "dependency-submission.yml"
        cls.raw_content = cls.workflow_path.read_text(encoding="utf-8")
        cls.workflow = yaml.safe_load(cls.raw_content)

    def test_workflow_triggers_and_permissions(self):
        self.assertIn("'on':", self.raw_content)
        triggers = self.workflow.get("on") or self.workflow.get(True)
        self.assertIsInstance(triggers, dict)
        self.assertIn("push", triggers)
        self.assertEqual(triggers["push"]["branches"], ["main"])
        self.assertIn("workflow_dispatch", triggers)
        self.assertEqual(self.workflow.get("permissions"), {"contents": "write"})

    def test_job_and_step_configuration(self):
        jobs = self.workflow.get("jobs", {})
        self.assertIn("dependency-submission", jobs)
        job = jobs["dependency-submission"]
        self.assertEqual(job.get("runs-on"), "ubuntu-latest")
        steps = job.get("steps", [])
        uses = [s.get("uses", "") for s in steps]
        self.assertTrue(any("actions/checkout" in u for u in uses))
        self.assertTrue(any("actions/setup-java" in u for u in uses))
        sub_steps = [s for s in steps if "gradle/actions/dependency-submission" in s.get("uses", "")]
        self.assertEqual(len(sub_steps), 1)
        self.assertEqual(sub_steps[0].get("with", {}).get("build-root-directory"), "backend")


class DependencyReviewWorkflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow_path = REPOSITORY_ROOT / ".github" / "workflows" / "dependency-review.yml"
        cls.raw_content = cls.workflow_path.read_text(encoding="utf-8")
        cls.workflow = yaml.safe_load(cls.raw_content)

    def test_workflow_triggers_and_permissions(self):
        self.assertIn("'on':", self.raw_content)
        triggers = self.workflow.get("on") or self.workflow.get(True)
        self.assertIsInstance(triggers, dict)
        self.assertIn("pull_request", triggers)
        self.assertEqual(triggers["pull_request"]["branches"], ["main", "desktop/local-application"])
        self.assertEqual(self.workflow.get("permissions"), {"contents": "read"})

    def test_job_and_step_configuration(self):
        jobs = self.workflow.get("jobs", {})
        self.assertIn("dependency-review", jobs)
        job = jobs["dependency-review"]
        self.assertEqual(job.get("runs-on"), "ubuntu-latest")
        steps = job.get("steps", [])
        uses = [s.get("uses", "") for s in steps]
        self.assertTrue(any("actions/checkout" in u for u in uses))
        review_steps = [s for s in steps if "actions/dependency-review-action" in s.get("uses", "")]
        self.assertEqual(len(review_steps), 1)
        step = review_steps[0]
        self.assertEqual(step.get("with", {}).get("fail-on-severity"), "high")


class CodeqlWorkflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow_path = REPOSITORY_ROOT / ".github" / "workflows" / "codeql.yml"
        cls.raw_content = cls.workflow_path.read_text(encoding="utf-8")
        cls.workflow = yaml.safe_load(cls.raw_content)

    def test_workflow_triggers_and_permissions(self):
        self.assertIn("'on':", self.raw_content)
        triggers = self.workflow.get("on") or self.workflow.get(True)
        self.assertIsInstance(triggers, dict)
        self.assertIn("push", triggers)
        self.assertEqual(triggers["push"]["branches"], ["main"])
        self.assertIn("pull_request", triggers)
        self.assertEqual(triggers["pull_request"]["branches"], ["main", "desktop/local-application"])
        self.assertIn("schedule", triggers)

        permissions = self.workflow.get("permissions", {})
        self.assertEqual(permissions.get("security-events"), "write")
        self.assertEqual(permissions.get("contents"), "read")

    def test_matrix_languages_and_build_modes(self):
        jobs = self.workflow.get("jobs", {})
        self.assertIn("analyze", jobs)
        job = jobs["analyze"]
        strategy = job.get("strategy", {})
        matrix = strategy.get("matrix", {})
        matrix_include = matrix.get("include", [])

        lang_to_mode = {item["language"]: item["build-mode"] for item in matrix_include}
        self.assertIn("actions", lang_to_mode)
        self.assertEqual(lang_to_mode["actions"], "none")

        self.assertIn("javascript-typescript", lang_to_mode)
        self.assertEqual(lang_to_mode["javascript-typescript"], "none")

        self.assertIn("python", lang_to_mode)
        self.assertEqual(lang_to_mode["python"], "none")

        self.assertIn("java-kotlin", lang_to_mode)
        self.assertEqual(lang_to_mode["java-kotlin"], "manual")

    def test_manual_build_steps_configured(self):
        jobs = self.workflow.get("jobs", {})
        job = jobs["analyze"]
        steps = job.get("steps", [])

        # Check Java 21 setup step
        java_steps = [s for s in steps if "actions/setup-java" in s.get("uses", "")]
        self.assertTrue(len(java_steps) >= 1, "Expected actions/setup-java step")
        java_step = java_steps[0]
        self.assertEqual(str(java_step.get("with", {}).get("java-version")), "21")
        self.assertIn("matrix.build-mode == 'manual'", java_step.get("if", ""))

        # Check build step
        build_steps = [s for s in steps if "./gradlew" in s.get("run", "")]
        self.assertTrue(len(build_steps) >= 1, "Expected ./gradlew build step")
        build_step = build_steps[0]
        self.assertIn("matrix.build-mode == 'manual'", build_step.get("if", ""))
        self.assertEqual(build_step.get("working-directory"), "backend")


if __name__ == "__main__":
    unittest.main()

