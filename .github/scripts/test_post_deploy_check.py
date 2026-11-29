"""Check the public post-deploy probe against a local server."""
import contextlib
import http.server
import importlib.util
import io
import json
from pathlib import Path
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("post_deploy_check", ROOT / "deploy/digitalocean/post_deploy_check.py")
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)

HEALTHY = {
    "/healthz": (200, "text/plain", b"ok\n"),
    "/": (200, "text/html; charset=utf-8", b'<!doctype html><div id="root"></div>'),
    "/api/v1/quizzes?page=0&size=1": (200, "application/json", b"[]"),
    "/api/v1/quizzes/summary": (200, "application/json", b'{"totalQuizzes":3,"totalSubjects":1}'),
}


class Site(http.server.BaseHTTPRequestHandler):
    routes = HEALTHY
    seen = []

    def do_GET(self):
        self.seen.append(self.path)
        status, content_type, body = self.routes.get(self.path, (404, "text/plain", b"missing"))
        if body == b"TRUNCATE":
            # Announce a longer chunk, then close: the client raises IncompleteRead.
            self.protocol_version = "HTTP/1.1"
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            self.wfile.write(b'40\r\n{"total')
            self.wfile.flush()
            self.close_connection = True
            return
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


class PostDeployCheckTest(unittest.TestCase):
    def setUp(self):
        Site.routes = dict(HEALTHY)
        Site.seen = []
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.origin = "http://127.0.0.1:%d" % self.server.server_address[1]
        self.sleeps = []

    def healthy(self, component, attempts=1):
        with contextlib.redirect_stderr(io.StringIO()) as errors:
            result = probe.healthy(self.origin, component, attempts, 10, timeout=5, sleep=self.sleeps.append)
        self.errors = errors.getvalue()
        return result

    def test_a_healthy_site_passes_for_both_components(self):
        self.assertTrue(self.healthy("backend"))
        self.assertTrue(self.healthy("frontend"))

    def test_backend_checks_only_what_the_backend_owns(self):
        Site.routes["/healthz"] = (502, "text/plain", b"bad gateway")
        Site.routes["/"] = (502, "text/plain", b"bad gateway")
        self.assertTrue(self.healthy("backend"))
        self.assertNotIn("/healthz", Site.seen)
        self.assertFalse(self.healthy("frontend"))

    def test_frontend_also_checks_the_api_its_edge_routes(self):
        Site.routes["/api/v1/quizzes/summary"] = (502, "text/plain", b"bad gateway")
        self.assertFalse(self.healthy("frontend"))
        self.assertFalse(self.healthy("backend"))

    def test_invalid_payloads_are_unhealthy(self):
        for path, response in (
                ("/api/v1/quizzes?page=0&size=1", (200, "application/json", b"{}")),
                ("/api/v1/quizzes/summary", (200, "application/json", b'{"totalQuizzes":-1,"totalSubjects":1}')),
                ("/api/v1/quizzes/summary", (200, "application/json", b"not json")),
                ("/", (200, "text/html", b"<html>maintenance</html>")),
                ("/healthz", (200, "text/plain", b"starting"))):
            with self.subTest(path=path, body=response[2]):
                Site.routes = dict(HEALTHY)
                Site.routes[path] = response
                self.assertFalse(self.healthy("frontend"))

    def test_retries_until_healthy_and_reports_no_response_bodies(self):
        Site.routes["/api/v1/quizzes/summary"] = (500, "text/plain", b"secret-stack-trace")
        calls = []

        def recover(seconds):
            calls.append(seconds)
            Site.routes["/api/v1/quizzes/summary"] = HEALTHY["/api/v1/quizzes/summary"]

        with contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertTrue(probe.healthy(self.origin, "backend", 3, 7, timeout=5, sleep=recover))
        self.assertEqual(calls, [7])
        self.assertIn("Attempt 1/3", errors.getvalue())
        self.assertNotIn("secret-stack-trace", errors.getvalue())

    def test_a_truncated_response_is_retried(self):
        Site.routes["/api/v1/quizzes/summary"] = (200, "application/json", b"TRUNCATE")
        calls = []

        def recover(seconds):
            calls.append(seconds)
            Site.routes["/api/v1/quizzes/summary"] = HEALTHY["/api/v1/quizzes/summary"]

        with contextlib.redirect_stderr(io.StringIO()):
            self.assertTrue(probe.healthy(self.origin, "backend", 2, 1, timeout=5, sleep=recover))
        self.assertEqual(calls, [1])

    def test_gives_up_after_the_last_attempt_without_a_trailing_wait(self):
        Site.routes["/api/v1/quizzes/summary"] = (503, "text/plain", b"down")
        self.assertFalse(self.healthy("backend", attempts=3))
        self.assertEqual(self.sleeps, [10, 10])

    def test_unreachable_origin_is_unhealthy(self):
        self.server.shutdown()
        self.server.server_close()
        self.assertFalse(self.healthy("backend"))

    def test_only_bare_origins_are_accepted(self):
        self.assertEqual(probe.origin("https://quiz.example.org/"), "https://quiz.example.org")
        for value in ("quiz.example.org", "ftp://quiz.example.org", "https://quiz.example.org/api",
                      "https://user:pw@quiz.example.org", "https://quiz.example.org?x=1", "https://"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    probe.origin(value)

    def test_command_line_exit_status(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(probe.main(["--origin", self.origin, "--component", "backend", "--attempts", "1"]), 0)
        self.assertEqual(out.getvalue().strip(), "healthy")
        Site.routes["/api/v1/quizzes?page=0&size=1"] = (500, "text/plain", b"x")
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(probe.main(["--origin", self.origin, "--component", "backend",
                                         "--attempts", "1", "--interval", "0"]), 1)
        self.assertEqual(out.getvalue().strip(), "unhealthy")


if __name__ == "__main__":
    unittest.main()
