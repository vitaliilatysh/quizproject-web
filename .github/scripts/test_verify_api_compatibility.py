import io
import json
import os
import runpy
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import verify_api_compatibility as gate

REPO = "owner/repo"
SOURCE = "a" * 40
WORKFLOW_SHA = "b" * 40
IMAGE = gate.BACKEND + "@sha256:" + "c" * 64


def run(**changes):
    return {**dict(id=1, head_sha=SOURCE, head_branch="main", event="push", run_attempt=1,
                   head_repository={"full_name": REPO}, status="completed", conclusion="success"), **changes}


def record(**changes):
    return {**dict(name=gate.record_name(SOURCE, IMAGE, 1), expired=False, size_in_bytes=100), **changes}


class CompatibilityTest(unittest.TestCase):
    def api(self, runs=None, artifacts=None):
        api = mock.Mock()
        api.runs.return_value = [run()] if runs is None else runs
        api.artifacts.return_value = [record()] if artifacts is None else artifacts
        return api

    def verify(self, api, **changes):
        args = dict(repo=REPO, source_sha=SOURCE, workflow_sha=WORKFLOW_SHA, backend_image=IMAGE,
                    wait_seconds=0, api=api)
        args.update(changes)
        with mock.patch("sys.stdout", new=io.StringIO()):
            return gate.verify(**args)

    def test_exact_pair_reuses_a_successful_run_without_dispatch(self):
        api = self.api()
        self.verify(api)
        api.runs.assert_called_once_with({SOURCE, WORKFLOW_SHA})
        api.dispatch.assert_not_called()

    def test_current_workflow_can_test_an_older_image_source(self):
        self.verify(self.api([run(head_sha=WORKFLOW_SHA, event="workflow_dispatch")]))

    def test_other_source_backend_and_attempt_cannot_approve(self):
        for name in (gate.record_name("d" * 40, IMAGE, 1),
                     gate.record_name(SOURCE, IMAGE.replace("c" * 64, "d" * 64), 1),
                     gate.record_name(SOURCE, IMAGE, 2)):
            with self.subTest(name=name), self.assertRaisesRegex(RuntimeError, "no successful"):
                self.verify(self.api(artifacts=[record(name=name)]))

    def test_expired_empty_and_incomplete_artifacts_cannot_approve(self):
        for artifacts in ([], [record(expired=True)], [record(size_in_bytes=0)],
                          [{"name": gate.record_name(SOURCE, IMAGE, 1)}]):
            with self.subTest(artifacts=artifacts), self.assertRaises(RuntimeError):
                self.verify(self.api(artifacts=artifacts))

    def test_untrusted_events_branches_repositories_and_heads_cannot_approve(self):
        for changes in ({"event": "pull_request"}, {"event": "schedule"}, {"event": "workflow_run"},
                        {"head_branch": "feature"}, {"head_sha": "d" * 40},
                        {"head_repository": None}, {"head_repository": {"full_name": "fork/repo"}}):
            api = self.api([run(**changes)])
            with self.subTest(changes=changes), self.assertRaises(RuntimeError):
                self.verify(api)
            api.artifacts.assert_not_called()

    def test_latest_pair_failure_overrides_an_old_success(self):
        for conclusion in ("failure", "cancelled", "skipped", "timed_out"):
            api = self.api([run(), run(id=2, conclusion=conclusion)])
            with self.subTest(conclusion=conclusion), self.assertRaisesRegex(RuntimeError, "latest browser"):
                self.verify(api)
            api.dispatch.assert_not_called()

    def test_other_pair_failure_does_not_override_the_requested_pair(self):
        api = self.api([run(), run(id=2, conclusion="failure")])
        api.artifacts.side_effect = lambda row: [record()] if row["id"] == 1 else []
        self.verify(api)

    def test_rerun_must_record_its_current_attempt(self):
        api = self.api([run(run_attempt=2)])
        with self.assertRaises(RuntimeError):
            self.verify(api)
        api.artifacts.return_value = [record(name=gate.record_name(SOURCE, IMAGE, 2))]
        self.verify(api)

    def test_pending_runs_and_newer_unknown_runs_never_reuse_old_success(self):
        for rows in ([run(status="in_progress", conclusion=None)],
                     [run(), run(id=2, status="queued", conclusion=None)]):
            api = self.api(rows)
            api.artifacts.side_effect = lambda row: [record()] if row["id"] == 1 else []
            with self.subTest(rows=rows), self.assertRaisesRegex(RuntimeError, "no successful"):
                self.verify(api)

    def test_parallel_push_run_is_awaited_without_duplicate_dispatch(self):
        api = self.api()
        api.runs.side_effect = [[run(status="in_progress", conclusion=None)], [run()]]
        sleep = mock.Mock()
        self.verify(api, wait_seconds=30, clock=lambda: 0, sleep=sleep)
        api.dispatch.assert_not_called()
        sleep.assert_called_once_with(10)

    def test_missing_pair_dispatches_once_and_waits_for_the_recorded_result(self):
        api = self.api()
        api.runs.side_effect = [[], [], [run(status="in_progress", conclusion=None)], [run()]]
        self.verify(api, wait_seconds=30, clock=lambda: 0, sleep=mock.Mock())
        api.dispatch.assert_called_once_with(SOURCE, WORKFLOW_SHA, IMAGE)

    def test_a_running_check_for_another_known_pair_does_not_delay_dispatch(self):
        api = self.api()
        api.runs.side_effect = [[run(status="in_progress", conclusion=None)], [run(id=2)]]
        other = record(name=gate.record_name(SOURCE, IMAGE.replace("c" * 64, "d" * 64), 1))
        api.artifacts.side_effect = lambda row: [other] if row["id"] == 1 else [record()]
        self.verify(api, wait_seconds=30, clock=lambda: 0, sleep=mock.Mock())
        api.dispatch.assert_called_once_with(SOURCE, WORKFLOW_SHA, IMAGE)

    def test_waiting_without_a_record_times_out_instead_of_dispatching_repeatedly(self):
        api = self.api([])
        clock = mock.Mock(side_effect=[0, 0, 0, 20])
        with self.assertRaisesRegex(RuntimeError, "no successful"):
            self.verify(api, wait_seconds=20, clock=clock, sleep=mock.Mock())
        api.dispatch.assert_called_once()

    def test_invalid_inputs_never_contact_github(self):
        for changes in ({"repo": "../repo"}, {"source_sha": "main"}, {"workflow_sha": "main"},
                        {"backend_image": gate.BACKEND + ":main"}, {"backend_image": IMAGE + ";reboot"},
                        {"backend_image": IMAGE.replace("ghcr.io", "ghcrXio")},
                        {"wait_seconds": -1}, {"wait_seconds": 1501}):
            api = self.api()
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.verify(api, **changes)
            api.runs.assert_not_called()

    def test_api_errors_fail_closed(self):
        api = self.api()
        api.artifacts.side_effect = OSError("GitHub unavailable")
        with self.assertRaises(OSError):
            self.verify(api)

    def test_default_client_is_used_when_no_api_is_injected(self):
        api = self.api()
        with mock.patch.object(gate, "GitHub", return_value=api) as client:
            self.verify(None)
        client.assert_called_once_with(REPO)


class GitHubClientTest(unittest.TestCase):
    def test_run_queries_are_scoped_and_deduplicated(self):
        api = gate.GitHub(REPO)
        with mock.patch.object(api, "request", return_value={"workflow_runs": [run()]}) as request:
            self.assertEqual(api.runs({SOURCE, WORKFLOW_SHA}), [run()])
        self.assertEqual(request.call_count, 4)
        for call in request.call_args_list:
            path = urlsplit(call.args[0])
            self.assertEqual(path.path, "actions/workflows/e2e-published-image.yml/runs")
            query = parse_qs(path.query)
            self.assertIn(query["head_sha"][0], (SOURCE, WORKFLOW_SHA))
            self.assertEqual(query["branch"], ["main"])
            self.assertIn(query["event"][0], ("push", "workflow_dispatch"))

    def test_artifact_listing_and_scoped_dispatch(self):
        api = gate.GitHub(REPO)
        with mock.patch.object(api, "request", side_effect=[{"artifacts": [record()]}]) as request:
            self.assertEqual(api.artifacts(run()), [record()])
        request.assert_called_once_with("actions/runs/1/artifacts?per_page=100")
        with mock.patch.object(api, "request", side_effect=[{"sha": WORKFLOW_SHA}, None]) as request:
            api.dispatch(SOURCE, WORKFLOW_SHA, IMAGE)
        self.assertEqual(request.call_args_list[1], mock.call(
            "actions/workflows/e2e-published-image.yml/dispatches",
            {"ref": "main", "inputs": {"frontend_sha": SOURCE, "image_ref": "sha256:" + "c" * 64}}))
        with mock.patch.object(api, "request", return_value={"sha": "d" * 40}) as request:
            with self.assertRaisesRegex(RuntimeError, "main moved"):
                api.dispatch(SOURCE, WORKFLOW_SHA, IMAGE)
            self.assertEqual(request.call_count, 1)

    def test_http_uses_json_auth_and_a_bounded_timeout(self):
        response = io.BytesIO(b'{"ok": true}')
        response.status = 200
        with mock.patch.dict(os.environ, {"GH_TOKEN": "test-token"}), \
                mock.patch.object(gate.urllib.request, "urlopen", return_value=response) as open_url:
            self.assertEqual(gate.GitHub(REPO).request("test"), {"ok": True})
        request = open_url.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.github.com/repos/owner/repo/test")
        self.assertEqual(request.get_header("Authorization"), "Bearer test-token")
        self.assertIsNone(request.data)
        self.assertEqual(open_url.call_args.kwargs, {"timeout": 30})
        response = io.BytesIO()
        response.status = 204
        with mock.patch.dict(os.environ, {"GH_TOKEN": "test-token"}), \
                mock.patch.object(gate.urllib.request, "urlopen", return_value=response) as open_url:
            self.assertIsNone(gate.GitHub(REPO).request("dispatch", {"ref": "main"}))
        self.assertEqual(json.loads(open_url.call_args.args[0].data), {"ref": "main"})

    def test_cli_wires_validated_arguments_to_the_gate(self):
        args = ["verify_api_compatibility.py", "--repo", REPO, "--source-sha", SOURCE,
                "--workflow-sha", WORKFLOW_SHA, "--backend-image", IMAGE, "--wait-seconds", "0"]
        def response(request, timeout):
            payload = {"workflow_runs": [run()]} if "/runs?" in request.full_url else {"artifacts": [record()]}
            stream = io.BytesIO(json.dumps(payload).encode())
            stream.status = 200
            return stream

        with mock.patch("sys.argv", args), mock.patch.dict(os.environ, {"GH_TOKEN": "test-token"}), \
                mock.patch.object(gate.urllib.request, "urlopen", side_effect=response), \
                mock.patch("sys.stdout", new=io.StringIO()):
            runpy.run_path(str(Path(gate.__file__)), run_name="__main__")


if __name__ == "__main__":
    unittest.main()
