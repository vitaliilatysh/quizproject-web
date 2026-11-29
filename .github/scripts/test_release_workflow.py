"""Keep the release workflow publishing only checked main commits."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/release.yml"


class ReleaseWorkflowTest(unittest.TestCase):
    def setUp(self):
        self.workflow = WORKFLOW.read_text(encoding="utf-8")
        self.steps = self.workflow.split("      - name: ")

    def step(self, name):
        return next(step for step in self.steps if step.startswith(name + "\n"))

    def test_only_manual_runs_from_the_default_branch(self):
        self.assertIn("on:\n  workflow_dispatch:\n", self.workflow)
        self.assertNotIn("pull_request", self.workflow)
        self.assertIn("if: github.ref == 'refs/heads/main'", self.workflow)

    def test_write_access_is_scoped_to_the_job(self):
        self.assertIn("permissions: {}\n", self.workflow)
        self.assertIn("    permissions:\n      contents: write\n      actions: read\n", self.workflow)

    def test_inputs_reach_shell_only_through_the_environment(self):
        for step in self.steps[1:]:
            run = step.split("run: |", 1)[-1] if "run: |" in step else ""
            self.assertNotIn("${{ inputs.", run)
        self.assertIn("VERSION: ${{ inputs.version }}", self.workflow)
        self.assertIn("NOTES: ${{ inputs.notes }}", self.workflow)

    def test_version_commit_and_tag_are_validated(self):
        validate = self.step("Validate the version and commit")
        self.assertIn('^v[0-9]+\\.[0-9]+\\.[0-9]+$', validate)
        self.assertIn('^[0-9a-f]{40}$', validate)
        self.assertIn('compare/${RELEASE_SHA}...main', validate)
        self.assertIn("git/ref/tags/${VERSION}", validate)

    def test_release_checks_gate_the_release(self):
        gate = self.step("Require the release checks to have passed")
        self.assertIn("--branch main", gate)
        self.assertIn('--sha "${RELEASE_SHA}"', gate)
        self.assertEqual(["ci.yml","sonarqube.yml","container.yml","e2e.yml"], re.findall(r"--workflow (\S+)", gate))
        release = self.step("Create the release")
        self.assertIn('--target "${RELEASE_SHA}"', release)
        self.assertLess(self.workflow.index(gate), self.workflow.index(release))


if __name__ == "__main__":
    unittest.main()
