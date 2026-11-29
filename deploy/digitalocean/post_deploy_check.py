#!/usr/bin/env python3
"""Decide whether production answers correctly through its public origin.

The deploy workflow runs this once before a rollout (the baseline) and again
after it. Only a release that turns a healthy baseline unhealthy is rolled
back automatically, so an outage that predates the deploy, or one caused by the
other repository's stack, never triggers a rollback.
"""
import argparse
import http.client
import json
import re
import sys
import time
import urllib.parse
import urllib.request

LIMIT = 1048576


class CheckFailed(RuntimeError):
    """Fixed messages that never contain response bodies."""


def origin(value):
    parsed = urllib.parse.urlsplit(value.rstrip("/"))
    if (parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.path
            or parsed.query or parsed.fragment or parsed.username or parsed.password
            or not re.fullmatch(r"[A-Za-z0-9.-]+", parsed.hostname)):
        raise ValueError("Expected a bare public origin such as https://example.org.")
    return parsed.scheme + "://" + parsed.netloc


def fetch(url, timeout):
    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        if response.status != 200:
            raise CheckFailed("Unexpected HTTP status.")
        data = response.read(LIMIT + 1)
        content_type = response.headers.get("Content-Type", "")
    if len(data) > LIMIT:
        raise CheckFailed("Unexpected response size.")
    return data, content_type


def check_api(base, timeout):
    quizzes = json.loads(fetch(base + "/api/v1/quizzes?page=0&size=1", timeout)[0])
    summary = json.loads(fetch(base + "/api/v1/quizzes/summary", timeout)[0])
    if not isinstance(quizzes, list) or not isinstance(summary, dict):
        raise CheckFailed("Public API response is invalid.")
    if any(type(summary.get(key)) is not int or summary[key] < 0
           for key in ("totalQuizzes", "totalSubjects")):
        raise CheckFailed("Catalogue totals are invalid.")


def check_frontend(base, timeout):
    if fetch(base + "/healthz", timeout)[0].strip() != b"ok":
        raise CheckFailed("Frontend health check failed.")
    page, content_type = fetch(base + "/", timeout)
    if not content_type.startswith("text/html") or b'id="root"' not in page:
        raise CheckFailed("Frontend page is invalid.")


CHECKS = {
    # The backend owns only the API; the page belongs to the other stack.
    "backend": (check_api,),
    # The frontend stack owns the page and the edge that routes the API.
    "frontend": (check_frontend, check_api),
}


def healthy(base, component, attempts, interval, timeout=10, sleep=time.sleep):
    for attempt in range(1, attempts + 1):
        try:
            for check in CHECKS[component]:
                check(base, timeout)
            return True
        # A truncated or malformed response is one failed attempt, not an outage.
        except (OSError, ValueError, http.client.HTTPException, CheckFailed) as error:
            message = str(error) if type(error) is CheckFailed else "Request failed."
            print(f"Attempt {attempt}/{attempts}: {message}", file=sys.stderr)
        if attempt < attempts:
            sleep(interval)
    return False


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--component", choices=sorted(CHECKS), required=True)
    parser.add_argument("--attempts", type=int, default=6)
    parser.add_argument("--interval", type=float, default=10)
    args = parser.parse_args(argv)
    if not 1 <= args.attempts <= 30 or not 0 <= args.interval <= 60:
        parser.error("attempts must be 1-30 and interval 0-60 seconds")
    ok = healthy(origin(args.origin), args.component, args.attempts, args.interval)
    print("healthy" if ok else "unhealthy")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
