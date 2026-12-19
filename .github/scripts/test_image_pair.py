"""Image identity, evidence isolation and unmodified-container browser checks."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
ACTION = ROOT / ".github/actions/verify-image-pair"
SPEC = importlib.util.spec_from_file_location("image_pair", ACTION / "pair.py")
pair = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pair)
B = pair.BACKEND + "@sha256:" + "a" * 64
F = pair.FRONTEND + "@sha256:" + "b" * 64
H = "c" * 40


class ImagePairTest(unittest.TestCase):
    def test_evidence_binds_both_digests_harness_and_attempt(self):
        name = pair.proof_name(B, F, H, 1)
        self.assertLess(len(name), 256)
        for args in [(B.replace("a" * 64, "d" * 64), F, H, 1),
                     (B, F.replace("b" * 64, "d" * 64), H, 1),
                     (B, F, "d" * 40, 1), (B, F, H, 2)]:
            self.assertNotEqual(pair.proof_name(*args), name)

    def test_rejects_tags_other_registries_invalid_harness_and_attempts(self):
        for args in [(pair.BACKEND + ":main", F, H, 1), (B, B, H, 1),
                     (B, F, "main", 1), (B, F, H, 0), (B, F, H, "1\nx=y")]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                pair.proof_name(*args)

    def test_cache_requires_successful_own_container_run_current_attempt(self):
        run = {"path": ".github/workflows/container.yml", "head_repository": {"full_name": "owner/repo"},
               "event": "pull_request", "status": "completed", "conclusion": "success", "run_attempt": 1}
        artifacts = [{"name": pair.proof_name(B, F, H, 1), "expired": False, "size_in_bytes": 100}]
        self.assertTrue(pair.reusable(run, artifacts, B, F, H, "owner/repo"))
        for key, value in [("path", ".github/workflows/other.yml"), ("head_repository", None),
                           ("event", "pull_request_target"), ("status", "in_progress"),
                           ("conclusion", "failure"), ("run_attempt", 2)]:
            with self.subTest(key=key):
                self.assertFalse(pair.reusable({**run, key: value}, artifacts, B, F, H, "owner/repo"))
        for change in [{"expired": True}, {"size_in_bytes": 0}, {"name": pair.proof_name(B, F, "d" * 40, 1)}]:
            self.assertFalse(pair.reusable(run, [{**artifacts[0], **change}], B, F, H, "owner/repo"))

    def test_resolve_verifies_signature_before_pulling_immutable_digest(self):
        with mock.patch.object(pair, "command", return_value="sha256:" + "b" * 64), \
             mock.patch.object(pair.subprocess, "run") as verify, mock.patch.object(pair, "docker") as docker:
            self.assertEqual(pair.resolve(pair.FRONTEND + ":main", pair.FRONTEND), F)
            self.assertEqual(verify.call_args.args[0][-1], F)
            self.assertIn(r"quizproject\-web/\.github/workflows/container", verify.call_args.args[0][-2])
            docker.assert_called_once_with("pull", F)

    def test_resolve_rejects_arbitrary_image_before_running_commands(self):
        with mock.patch.object(pair, "command") as command, self.assertRaises(ValueError):
            pair.resolve("evil/image:main", pair.FRONTEND)
        command.assert_not_called()

    def test_registry_cannot_substitute_a_requested_digest(self):
        with mock.patch.object(pair, "command", return_value="sha256:" + "d" * 64), self.assertRaises(ValueError):
            pair.resolve(F, pair.FRONTEND)

    def test_unsigned_image_is_never_pulled(self):
        with mock.patch.object(pair, "command", return_value="sha256:" + "b" * 64), \
             mock.patch.object(pair.subprocess, "run", side_effect=RuntimeError("unsigned")), \
             mock.patch.object(pair, "docker") as docker, self.assertRaises(RuntimeError):
            pair.resolve(F, pair.FRONTEND)
        docker.assert_not_called()

    def test_oci_digest_and_source_are_checked_before_import(self):
        raw = b'{"mediaType":"application/vnd.oci.image.index.v1+json"}'
        backend = pair.BACKEND + "@sha256:" + hashlib.sha256(raw).hexdigest()
        env = {"RUNNER_TEMP": "/tmp", "PAIR_BACKEND": backend, "PAIR_SOURCE": H}
        config = json.dumps({"config": {"Labels": {"org.opencontainers.image.revision": H}}})
        with mock.patch.dict(os.environ, env), mock.patch.object(pair.subprocess, "check_output", return_value=raw), \
             mock.patch.object(pair, "command", side_effect=[config, "copied"]) as command, \
             mock.patch.object(pair, "docker", side_effect=["loaded", H]) as docker:
            pair.load_archive()
            self.assertIn("--override-arch", command.call_args.args)
            self.assertIn("amd64", command.call_args.args)
            self.assertEqual(docker.call_args_list[0].args[:2], ("load", "--input"))
        for changes in [{"PAIR_BACKEND": B}, {"PAIR_SOURCE": "d" * 40}]:
            with mock.patch.dict(os.environ, {**env, **changes}), \
                 mock.patch.object(pair.subprocess, "check_output", return_value=raw), \
                 mock.patch.object(pair, "command", return_value=config), \
                 mock.patch.object(pair, "docker") as docker, self.assertRaises(ValueError):
                pair.load_archive()
            docker.assert_not_called()

    def test_prepare_records_the_verified_pair_and_frontend_test_revision(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {"RUNNER_TEMP": directory, "GITHUB_OUTPUT": directory + "/output", "PAIR_FRONTEND": F,
                   "PAIR_BACKEND": B, "PAIR_HARNESS": H, "PAIR_ARCHIVE_ID": "123", "PAIR_SOURCE": H,
                   "PAIR_CACHE_RUN": "", "GITHUB_RUN_ID": "10", "GITHUB_RUN_ATTEMPT": "2"}
            with mock.patch.dict(os.environ, env), mock.patch.object(pair, "resolve", return_value=F), \
                 mock.patch.object(pair, "docker", return_value="d" * 40):
                pair.prepare()
            record = json.loads(Path(directory, "image-pair.json").read_text())
            self.assertEqual(record["backend_image"], B)
            self.assertEqual(record["frontend_image"], F)
            self.assertEqual(record["frontend_sha"], "d" * 40)
            self.assertEqual(record["harness_sha"], H)
            self.assertIsNone(record["reused_from"])
            self.assertIn("proof_name=" + pair.proof_name(B, F, H, 2), Path(directory, "output").read_text())

    def test_action_uses_shipped_frontend_and_disables_vite(self):
        action = (ACTION / "action.yml").read_text()
        self.assertIn("ref: ${{ steps.pair.outputs.frontend_sha }}", action)
        bootstrap = (ACTION / "bootstrap.sh").read_text()
        self.assertIn("const { webServer, ...config } = base", bootstrap)
        self.assertIn("npx playwright test --config=playwright.pair.config.ts", action)
        self.assertLess(action.index("Record the exact pair"), action.index("Run the full browser suite"))
        self.assertNotIn("secrets.", action)
        fixture = (ACTION / "fixtures.sh").read_text()
        self.assertIn("--host=unix:///var/run/docker.sock", fixture)
        self.assertIn('127.0.0.1:4180:8080 "$PAIR_FRONTEND"', fixture)
        self.assertIn("location /api/ { proxy_pass http://127.0.0.1:8081; }", fixture)
        self.assertNotIn("docker system prune", fixture)


if __name__ == "__main__":
    unittest.main()
