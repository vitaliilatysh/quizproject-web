"""Check that the browser proof and the production consumer use the same pair."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest

from verify_api_compatibility import BACKEND, record_name

ROOT = Path(__file__).resolve().parents[2]


class PublishedApiWorkflowTest(unittest.TestCase):
    def test_browser_proof_uses_the_checked_out_sha_and_verified_digest(self):
        workflow = (ROOT / ".github/workflows/e2e-published-image.yml").read_text()
        self.assertIn("  push:\n    branches: [main]\n  pull_request:", workflow)
        self.assertIn("ref: ${{ env.FRONTEND_SHA }}", workflow)
        self.assertIn('test "$(git rev-parse HEAD)" = "$FRONTEND_SHA"', workflow)
        self.assertLess(workflow.index("Verify the image signature"), workflow.index("Record the compatibility pair"))
        self.assertLess(workflow.index("Upload the compatibility pair"), workflow.index("Run full-stack browser tests"))
        self.assertIn("if-no-files-found: error", workflow)
        self.assertNotIn("secrets.", workflow)
        self.assertNotIn("actions: write", workflow)
        script = textwrap.dedent(workflow.split("python3 - <<'PY_RECORD'\n")[1].split("          PY_RECORD")[0])
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source = "a" * 40
            backend = BACKEND + "@sha256:" + "c" * 64
            env_file = base / "env"
            result = subprocess.run([sys.executable, "-B", "-c", script], cwd=base, text=True,
                                    capture_output=True, timeout=10, env={**os.environ,
                                    "FRONTEND_SHA": source, "DIGEST_REF": backend,
                                    "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "2",
                                    "GITHUB_ENV": str(env_file)})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(env_file.read_text(), "COMPATIBILITY_NAME=" + record_name(source, backend, 2) + "\n")
            self.assertEqual(json.loads((base / "api-compatibility.json").read_text()), {
                "frontend_sha": source, "backend_image": backend, "run_id": "123", "run_attempt": "2"})

    def test_deploy_checks_the_running_api_then_sends_the_same_digest_to_rollout(self):
        workflow = (ROOT / ".github/workflows/deploy-digitalocean.yml").read_text()
        gate = workflow.split("      - name: Verify compatibility with the running backend\n")[1]
        gate = gate.split("      # The fallback")[0]
        self.assertIn("env.DEPLOY_ENV == 'production' && env.SUPERSEDED_BY == ''", gate)
        self.assertIn('ship.sh --current-image backend "$DEPLOY_ENV"', gate)
        self.assertIn('--backend-image "$BACKEND_REF"', gate)
        self.assertIn('--source-sha "$IMAGE_SHA" --workflow-sha "$DEPLOY_SHA"', gate)
        self.assertIn('EXPECTED_BACKEND_IMAGE=$BACKEND_REF', gate)
        ship = workflow.split("      - name: Deploy the verified image over SSH\n")[1].split("      #")[0]
        self.assertIn('"${EXPECTED_BACKEND_IMAGE:-}"', ship)
        self.assertLess(workflow.index("Skip automatic deploys of superseded commits"), workflow.index(gate))
        self.assertLess(workflow.index(gate), workflow.index("Record the release to fall back to"))


if __name__ == "__main__":
    unittest.main()
