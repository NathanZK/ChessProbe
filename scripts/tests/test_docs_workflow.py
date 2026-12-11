import pathlib
import re
import unittest

import yaml

WORKFLOW = pathlib.Path(__file__).resolve().parents[2] / ".github" / "workflows" / "docs.yml"


def evaluate(expression, github, variables):
    """Evaluate the small subset of workflow expressions the Pages gates use (!, &&, ==, string literals and
    context lookups). GitHub compares strings case-insensitively and an unset variable is an empty string.
    Anything outside that subset raises, so a condition that grows more complex fails the test loudly."""
    expression = expression.strip()
    if expression.startswith("${{") and expression.endswith("}}"):
        expression = expression[3:-2].strip()
    if re.search(r"\|\||\(|\)|[a-z_]+\(", expression):
        raise AssertionError(f"unsupported expression, extend the test: {expression}")

    def lookup(match):
        name = match.group(0)
        if name == "github.event.repository.fork":
            return repr(bool(github["fork"]))
        if name == "github.ref":
            return repr(github["ref"].lower())
        if name == "github.event_name":
            return repr(github["event_name"].lower())
        if name.startswith("vars."):
            return repr(variables.get(name[5:], "").lower())
        raise AssertionError(f"unknown context {name}")

    py = re.sub(r"(?:github|vars)\.[A-Za-z_.]+", lookup, expression)
    py = re.sub(r"'([^']*)'", lambda m: repr(m.group(1).lower()), py)
    py = py.replace("&&", " and ").replace("!", " not ")
    return bool(eval(py, {"__builtins__": {}}, {}))  # noqa: S307 - input is the repository's own workflow text


class DocsWorkflowPublishingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw = WORKFLOW.read_text(encoding="utf-8")
        cls.workflow = yaml.safe_load(cls.raw)
        cls.jobs = cls.workflow["jobs"]

    def main_push(self, variables, fork=False):
        return {"fork": fork, "ref": "refs/heads/main", "event_name": "push"}, variables

    def test_deploy_is_paused_unless_the_variable_is_true(self):
        condition = self.jobs["deploy"]["if"]
        cases = [({}, False), ({"PAGES_PUBLISH_ENABLED": "false"}, False), ({"PAGES_PUBLISH_ENABLED": "yes"}, False),
                 ({"PAGES_PUBLISH_ENABLED": ""}, False), ({"PAGES_PUBLISH_ENABLED": "true"}, True),
                 ({"PAGES_PUBLISH_ENABLED": "TRUE"}, True)]
        for variables, expected in cases:
            self.assertEqual(evaluate(condition, *self.main_push(variables)), expected, variables)

    def test_deploy_still_needs_main_and_a_non_fork_even_when_enabled(self):
        condition = self.jobs["deploy"]["if"]
        enabled = {"PAGES_PUBLISH_ENABLED": "true"}
        self.assertFalse(evaluate(condition, {"fork": True, "ref": "refs/heads/main", "event_name": "push"}, enabled))
        self.assertFalse(evaluate(condition, {"fork": False, "ref": "refs/pull/1/merge", "event_name": "pull_request"}, enabled))
        self.assertFalse(evaluate(condition, {"fork": False, "ref": "refs/heads/other", "event_name": "push"}, enabled))

    def test_the_pages_artifact_is_uploaded_only_when_publishing_is_enabled(self):
        steps = self.jobs["site"]["steps"]
        upload = next(s for s in steps if "upload-pages-artifact" in s.get("uses", ""))
        self.assertEqual(upload["if"], "env.PUBLISH == 'true' && vars.PAGES_PUBLISH_ENABLED == 'true'")

    def test_documentation_build_and_checks_do_not_depend_on_the_variable(self):
        # Every job and step except the upload, the deploy job and the explanatory summary step ignores the switch.
        for name, job in self.jobs.items():
            if name == "deploy":
                continue
            self.assertNotIn("PAGES_PUBLISH_ENABLED", str(job.get("if", "")), name)
            for step in job.get("steps", []):
                text = str(step.get("if", ""))
                if "PAGES_PUBLISH_ENABLED" in text:
                    self.assertTrue("upload-pages-artifact" in step.get("uses", "") or step.get("name") == "Say that deployment is paused", step)
        site = self.jobs["site"]
        for step_name in ("Regenerate source-derived docs", "Stage site and check links and anchors",
                          "Build the static demo", "Load the built site under its base path"):
            step = next(s for s in site["steps"] if s.get("name") == step_name)
            self.assertNotIn("if", step, step_name)
        # The drift gate on pull requests and the sync PR are unchanged by the switch.
        self.assertEqual(self.jobs["drift"]["if"], "github.event_name == 'pull_request'")
        self.assertNotIn("PAGES_PUBLISH_ENABLED", str(self.jobs["sync-pr"]))

    def test_deploy_runs_in_the_protected_github_pages_environment(self):
        # The environment's required-reviewer rule (a repository setting) is what also stops re-runs of old runs,
        # whose workflow files predate the variable. It only applies to jobs that name the environment.
        deploy = self.jobs["deploy"]
        self.assertEqual(deploy["environment"]["name"], "github-pages")
        users = [name for name, job in self.jobs.items() if job.get("environment")]
        self.assertEqual(users, ["deploy"], "only the deploy job uses the environment")
        self.assertIn("actions/deploy-pages", " ".join(s.get("uses", "") for s in deploy["steps"]))

    def test_paused_steps_pass_the_variable_through_the_environment(self):
        step = next(s for s in self.jobs["site"]["steps"] if s.get("name") == "Say that deployment is paused")
        self.assertEqual(step["env"], {"PAGES_PUBLISH_ENABLED": "${{ vars.PAGES_PUBLISH_ENABLED }}"})
        self.assertNotIn("${{", step["run"], "no expression is interpolated into the shell source")

    def test_nothing_else_deploys_pages(self):
        self.assertEqual(self.raw.count("actions/deploy-pages"), 1)
        self.assertEqual(self.raw.count("actions/upload-pages-artifact"), 1)


if __name__ == "__main__":
    unittest.main()
