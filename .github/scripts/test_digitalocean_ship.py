"""Exercise ship.sh against fake ssh/scp, without a Droplet or real keys."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SHIP = ROOT / "deploy/digitalocean/ship.sh"
COMPONENT = "frontend"
REPOSITORY = "ghcr.io/vitaliilatysh/quizproject-web"
IMAGE = REPOSITORY + "@sha256:" + "b" * 64


class ShipTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.log = base / "calls.jsonl"
        bin_dir = base / "bin"
        bin_dir.mkdir()
        for tool in ("ssh", "scp"):
            fake = bin_dir / tool
            fake.write_text("""#!/usr/bin/env python3
import json,os,sys
with open(os.environ["FAKE_LOG"],"a") as handle: handle.write(json.dumps([sys.argv[0].rsplit("/",1)[-1]]+sys.argv[1:])+"\\n")
sys.stdout.write(os.environ.get("FAKE_OUTPUT",""))
""")
            fake.chmod(0o700)
        self.env = {**os.environ, "PATH": str(bin_dir) + os.pathsep + os.environ["PATH"],
                    "FAKE_LOG": str(self.log), "DO_HOST": "203.0.113.7", "DO_SSH_USER": "deploy",
                    "DO_SSH_KEY": "test-only-key", "DO_KNOWN_HOSTS": "test-only-hosts",
                    "RUNNER_TEMP": str(base)}

    def ship(self, *args, output=""):
        return subprocess.run(["bash", str(SHIP), *args], env={**self.env, "FAKE_OUTPUT": output},
                              text=True, capture_output=True, timeout=10)

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_current_image_prints_the_active_release_image(self):
        result = self.ship("--current-image", COMPONENT, "production", output=IMAGE + "\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, IMAGE + "\n")
        calls = self.calls()
        self.assertEqual([call[0] for call in calls], ["ssh"])
        self.assertIn("/opt/quizproject/production/" + COMPONENT + "/current/image.env", calls[0][-1])
        self.assertIn("StrictHostKeyChecking=yes", calls[0])

    def test_current_image_is_empty_before_the_first_deployment(self):
        result = self.ship("--current-image", COMPONENT, "production")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")

    def test_current_image_rejects_anything_but_an_immutable_image_of_this_component(self):
        for output in (REPOSITORY + ":latest\n", "ghcr.io/someone/else@sha256:" + "b" * 64 + "\n",
                       IMAGE + "\n" + IMAGE + "\n", IMAGE + ";reboot\n"):
            with self.subTest(output=output):
                result = self.ship("--current-image", COMPONENT, "production", output=output)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")

    def test_rollback_releases_are_shipped_like_any_other(self):
        result = self.ship(COMPONENT, "production", IMAGE, "123-1-rollback")
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        self.assertEqual([call[0] for call in calls], ["ssh", "scp", "ssh"])
        self.assertIn("/releases/123-1-rollback", calls[-1][-1])
        self.assertNotIn("test-only-key", json.dumps(calls) + result.stdout + result.stderr)

    def test_checked_backend_is_passed_to_the_remote_rollout(self):
        backend = "ghcr.io/vitaliilatysh/quizproject@sha256:" + "c" * 64
        result = self.ship(COMPONENT, "production", IMAGE, "123-1", backend)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.calls()[-1][-1].endswith("'" + backend + "'"))

    def test_mutable_or_foreign_expected_backend_is_rejected_before_ssh(self):
        for backend in ("ghcr.io/vitaliilatysh/quizproject:main", IMAGE,
                        "ghcrXio/vitaliilatysh/quizproject@sha256:" + "c" * 64):
            with self.subTest(backend=backend):
                result = self.ship(COMPONENT, "production", IMAGE, "123-1", backend)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.calls(), [])

    def test_release_ids_and_images_are_still_validated(self):
        for args in ((COMPONENT, "production", IMAGE, "123-1-other"),
                     (COMPONENT, "production", IMAGE, "../123-1"),
                     (COMPONENT, "production", REPOSITORY + ":main", "123-1"),
                     (COMPONENT, "production"),
                     ("--current-image", COMPONENT, "sandbox")):
            with self.subTest(args=args):
                self.assertNotEqual(self.ship(*args).returncode, 0)
                self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main()
