"""Contract checks for clean, retried, failed and incomplete browser evidence."""
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github/actions/verify-image-pair/report.py"
SPEC = importlib.util.spec_from_file_location("playwright_report", SCRIPT)
reporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reporter)


def result(expected=0, flaky=0, unexpected=0, skipped=0, retries=(), errors=()):
    return {
        "stats": dict(expected=expected, flaky=flaky, unexpected=unexpected, skipped=skipped),
        "errors": list(errors),
        "suites": [{"suites": [{"specs": [{"tests": [
            {"results": [{"retry": retry} for retry in attempts]} for attempts in retries
        ]}]}]}],
    }


class PlaywrightDiagnosticsTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / "results/results.json"

    def invoke(self, document, outcome="success"):
        if document is not None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(document if isinstance(document, str) else json.dumps(document))
        completed = subprocess.run([sys.executable, "-B", str(SCRIPT), str(self.path)],
            env={**os.environ, "PLAYWRIGHT_OUTCOME": outcome, "PLAYWRIGHT_SOURCE_SHA": "a" * 40,
                 "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "2",
                 "GITHUB_STEP_SUMMARY": str(self.root / "job-summary"),
                 "GITHUB_OUTPUT": str(self.root / "output")},
            capture_output=True, text=True, timeout=10)
        return completed, json.loads((self.path.parent / "summary.json").read_text())

    def test_clean_results_are_compact_and_tied_to_the_tested_revision_and_attempt(self):
        run, summary = self.invoke(result(expected=85, retries=[(0,)]))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertTrue(summary["available"])
        self.assertFalse(summary["diagnostics"])
        self.assertEqual((summary["expected"], summary["retry_attempts"]), (85, 0))
        self.assertEqual((summary["source_sha"], summary["run_id"], summary["run_attempt"]),
                         ("a" * 40, "123", "2"))
        self.assertEqual((self.root / "output").read_text(), "diagnostics=false\n")
        self.assertIn("| Expected | 85 |", (self.root / "job-summary").read_text())

    def test_success_after_retry_preserves_diagnostics_and_warns_without_failing(self):
        run, summary = self.invoke(result(expected=2, flaky=1, retries=[(0,), (0,), (0, 1)]))
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertTrue(summary["diagnostics"])
        self.assertEqual((summary["flaky"], summary["retried_tests"], summary["retry_attempts"]), (1, 1, 1))
        self.assertIn("::warning title=Playwright retries::", run.stdout)
        self.assertEqual((self.root / "output").read_text(), "diagnostics=true\n")

    def test_failed_retries_count_attempts_not_retry_indexes_or_only_flaky_tests(self):
        run, summary = self.invoke(result(unexpected=1, flaky=1, retries=[(0, 1, 2), (0, 1)]), "failure")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual((summary["retried_tests"], summary["retry_attempts"]), (2, 3))
        self.assertEqual(summary["outcome"], "failure")
        self.assertTrue(summary["diagnostics"])

    def test_projects_and_repeated_cases_are_distinct_but_are_not_retries(self):
        summary = reporter.metrics(result(expected=3, skipped=1, retries=[(0,), (0,), (0,), ()]))
        self.assertEqual((summary["retried_tests"], summary["retry_attempts"]), (0, 0))
        self.assertEqual(summary["skipped"], 1)

    def test_global_setup_error_is_visible_even_with_zero_test_failures(self):
        run, summary = self.invoke(result(errors=[{"message": "Setup failed"}]), "failure")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(summary["global_errors"], 1)
        self.assertTrue(summary["diagnostics"])
        self.assertIn("| Global errors | 1 |", (self.root / "job-summary").read_text())

    def test_cancelled_run_retains_partial_counts_and_diagnostics(self):
        run, summary = self.invoke(result(expected=2, skipped=3), "cancelled")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertTrue(summary["available"])
        self.assertTrue(summary["diagnostics"])
        self.assertEqual((summary["outcome"], summary["expected"]), ("cancelled", 2))

    def test_skipped_step_does_not_reuse_stale_successful_results(self):
        run, summary = self.invoke(result(expected=99), "skipped")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertFalse(summary["available"])
        self.assertNotIn("expected", summary)
        self.assertIn("did not run", summary["notice"])

    def test_missing_or_corrupt_results_never_become_a_measured_green_run(self):
        for document in (None, "{broken", [], {"stats": {}}, result(expected=True),
                         result(retries=[(-1,)]), {**result(), "errors": {}}):
            for outcome in ("success", "failure", "cancelled"):
                with self.subTest(document=document, outcome=outcome):
                    self.path.unlink(missing_ok=True)
                    run, summary = self.invoke(document, outcome)
                    self.assertEqual(run.returncode, int(outcome == "success"), run.stderr)
                    self.assertFalse(summary["available"])
                    self.assertTrue(summary["diagnostics"])
                    self.assertNotIn("expected", summary)

    def test_success_cannot_claim_unexpected_failures_or_global_errors(self):
        for document in (result(unexpected=1), result(errors=[{}])):
            run, summary = self.invoke(document)
            self.assertEqual(run.returncode, 1, run.stderr)
            self.assertTrue(summary["diagnostics"])

    def test_workflows_keep_the_browser_failure_gate_and_request_native_json(self):
        paths = [ROOT / ".github/workflows/e2e.yml",
                 ROOT / ".github/workflows/e2e-published-image.yml",
                 ROOT / ".github/actions/verify-image-pair/action.yml"]
        for path in paths:
            with self.subTest(path=path):
                text = path.read_text()
                browser = text.split("id: browser_tests", 1)[1].split("- name:", 1)[0]
                self.assertNotIn("continue-on-error", browser)
                self.assertNotIn("|| true", browser)
                self.assertIn("--reporter=github,html,json", browser)
                self.assertIn("PLAYWRIGHT_JSON_OUTPUT_FILE: playwright-results/results.json", browser)
                self.assertIn("steps.browser_tests.outcome", text)
                self.assertIn("steps.browser_summary.outputs.diagnostics == 'true'", text)
                self.assertIn("retention-days: 30", text)
                self.assertIn("playwright-results/summary.json", text)
                self.assertIn("test-results", text)

    def test_older_frontend_uses_helper_from_the_trusted_workflow_or_harness(self):
        workflow = (ROOT / ".github/workflows/e2e-published-image.yml").read_text()
        checkout = workflow.split("name: Check out trusted diagnostics helper", 1)[1].split("- name:", 1)[0]
        self.assertIn("ref: ${{ github.workflow_sha }}", checkout)
        self.assertIn("persist-credentials: false", checkout)
        self.assertIn(".workflow-tools/.github/actions/verify-image-pair/report.py", workflow)
        action = (ROOT / ".github/actions/verify-image-pair/action.yml").read_text()
        self.assertIn("PLAYWRIGHT_REPORTER: ${{ github.action_path }}/report.py", action)
        summary = action.split("name: Summarize Playwright outcomes", 1)[1].split("- name:", 1)[0]
        self.assertIn("steps.pair.outputs.reused != 'true'", summary)
        self.assertIn("steps.pair.outputs.frontend_sha", summary)

    def test_rerun_artifacts_do_not_conflict_with_or_overwrite_earlier_attempts(self):
        for path in [".github/workflows/e2e.yml", ".github/workflows/e2e-published-image.yml",
                     ".github/actions/verify-image-pair/action.yml"]:
            names = re.findall(r"^\s+name: ((?:playwright-|image-pair-(?:results|diagnostics)|api-(?:e2e|published)-log)[^\n]*)",
                               (ROOT / path).read_text(), re.MULTILINE)
            self.assertTrue(names, path)
            for name in names:
                with self.subTest(path=path, artifact=name):
                    first = name.replace("${{ github.run_attempt }}", "1")
                    second = name.replace("${{ github.run_attempt }}", "2")
                    self.assertNotEqual(first, second)


if __name__ == "__main__":
    unittest.main()
