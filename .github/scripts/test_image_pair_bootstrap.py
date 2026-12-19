"""Exercise the real bootstrap shell with mutually dependent test processes."""
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "actions/verify-image-pair/bootstrap.sh"
STUB = '''import os, pathlib, sys, time
role = sys.argv[1]
root = pathlib.Path(os.environ["BOOTSTRAP_EVENTS"])
(root / (role + "-started")).touch()
other = "fixtures" if role == "browser" else "browser"
deadline = time.monotonic() + 5
while not (root / (other + "-started")).exists() or (
        os.environ.get("BLOCK_ROLE") == role and not (root / "release").exists()):
    if time.monotonic() > deadline:
        sys.exit(95)
    time.sleep(0.01)
(root / (role + "-done")).touch()
sys.exit(int(os.environ.get(role.upper() + "_STATUS", "0")))
'''


class ImagePairBootstrapTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        (self.root / "stub.py").write_text(STUB)
        for name, body in {
            "npm": 'exec python3 "$BOOTSTRAP_STUB" browser',
            "npx": 'touch "$BOOTSTRAP_EVENTS/playwright-installed"\nexit "${PLAYWRIGHT_STATUS:-0}"',
            "fixtures": '[[ "$1" == start ]]\nexec python3 "$BOOTSTRAP_STUB" fixtures',
        }.items():
            command = self.bin / name
            command.write_text("#!/usr/bin/env bash\nset -euo pipefail\n" + body + "\n")
            command.chmod(0o755)
        self.env = {**os.environ, "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
                    "BOOTSTRAP_EVENTS": str(self.root), "BOOTSTRAP_STUB": str(self.root / "stub.py"),
                    "PAIR_FIXTURE": str(self.bin / "fixtures")}

    def run_bootstrap(self, **changes):
        return subprocess.run(["bash", str(SCRIPT)], cwd=self.root,
                              env={**self.env, **changes}, capture_output=True, text=True, timeout=10)

    def test_installation_and_fixtures_start_concurrently_before_configuration_is_ready(self):
        result = self.run_bootstrap()
        self.assertEqual(0, result.returncode, result.stderr)
        # Each stub requires the other to start, so sequential execution fails.
        for name in ("browser-done", "fixtures-done", "playwright-installed"):
            self.assertTrue((self.root / name).exists(), name)
        config = (self.root / "playwright.pair.config.ts").read_text()
        self.assertIn("const { webServer, ...config } = base", config)

    def test_fixture_failure_rejects_the_bootstrap(self):
        result = self.run_bootstrap(FIXTURES_STATUS="7")
        self.assertEqual(7, result.returncode, result.stderr)
        self.assertTrue((self.root / "playwright-installed").exists())

    def test_install_failure_does_not_run_playwright_install_or_write_config(self):
        result = self.run_bootstrap(BROWSER_STATUS="9", FIXTURES_STATUS="7")
        self.assertEqual(9, result.returncode, result.stderr)
        self.assertTrue((self.root / "fixtures-done").exists())
        self.assertFalse((self.root / "playwright-installed").exists())
        self.assertFalse((self.root / "playwright.pair.config.ts").exists())

    def test_chromium_install_failure_rejects_the_bootstrap_before_config_is_written(self):
        result = self.run_bootstrap(PLAYWRIGHT_STATUS="8")
        self.assertEqual(8, result.returncode, result.stderr)
        self.assertTrue((self.root / "fixtures-done").exists())
        self.assertFalse((self.root / "playwright.pair.config.ts").exists())

    def test_install_failure_waits_for_running_fixtures_before_cleanup_can_start(self):
        process = subprocess.Popen(["bash", str(SCRIPT)], cwd=self.root,
                                   env={**self.env, "BROWSER_STATUS": "9", "BLOCK_ROLE": "fixtures"},
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            deadline = time.monotonic() + 5
            while not (self.root / "browser-done").exists() and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertTrue((self.root / "browser-done").exists())
            self.assertIsNone(process.poll(), "Bootstrap returned while fixtures were still starting")
            (self.root / "release").touch()
            _, errors = process.communicate(timeout=10)
            self.assertEqual(9, process.returncode, errors)
            self.assertTrue((self.root / "fixtures-done").exists())
        finally:
            (self.root / "release").touch()
            process.communicate(timeout=10)


if __name__ == "__main__":
    unittest.main()
