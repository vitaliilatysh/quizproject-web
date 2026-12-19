"""Require a successful browser run for this frontend SHA and the deployed API digest."""
import argparse
import json
import os
import re
import time
import urllib.parse
import urllib.request

from verify_release import check_inputs

WORKFLOW = "e2e-published-image.yml"
BACKEND = "ghcr.io/vitaliilatysh/quizproject"


class GitHub:
    def __init__(self, repo):
        self.repo = repo

    def request(self, path, data=None):
        request = urllib.request.Request(
            f"https://api.github.com/repos/{self.repo}/{path}",
            data=None if data is None else json.dumps(data).encode(),
            headers={"Authorization": f"Bearer {os.environ['GH_TOKEN']}",
                     "Accept": "application/vnd.github+json", "Content-Type": "application/json",
                     "X-GitHub-Api-Version": "2022-11-28"})
        with urllib.request.urlopen(request, timeout=30) as response:
            return None if response.status == 204 else json.load(response)

    def runs(self, shas):
        runs = {}
        for sha in sorted(shas):
            for event in ("push", "workflow_dispatch"):
                query = urllib.parse.urlencode({"head_sha": sha, "branch": "main", "event": event,
                                                "per_page": 100})
                for run in self.request(f"actions/workflows/{WORKFLOW}/runs?{query}")["workflow_runs"]:
                    runs[run["id"]] = run
        return list(runs.values())

    def artifacts(self, run):
        return self.request(f"actions/runs/{run['id']}/artifacts?per_page=100")["artifacts"]

    def dispatch(self, source_sha, workflow_sha, backend_image):
        # A moving main must not dispatch unreviewed workflow code for an older rollout.
        if self.request("commits/main")["sha"] != workflow_sha:
            raise RuntimeError("main moved; use the deployment of its new head.")
        self.request(f"actions/workflows/{WORKFLOW}/dispatches", {
            "ref": "main", "inputs": {"frontend_sha": source_sha,
                                        "image_ref": backend_image.split("@", 1)[1]}})


def record_name(source_sha, backend_image, attempt):
    return f"api-compatibility-{source_sha}-{backend_image.rsplit(':', 1)[1]}-{attempt}"


def trusted(run, repo, shas):
    return (run.get("head_sha") in shas and run.get("head_branch") == "main"
            and run.get("event") in ("push", "workflow_dispatch")
            and (run.get("head_repository") or {}).get("full_name") == repo)


def status(api, repo, source_sha, workflow_sha, backend_image):
    shas = {source_sha, workflow_sha}
    runs = sorted((run for run in api.runs(shas) if trusted(run, repo, shas)),
                  key=lambda run: run["id"], reverse=True)[:20]
    matches = []
    pending_ids = []
    for run in runs:
        expected = record_name(source_sha, backend_image, run["run_attempt"])
        names = [item.get("name", "") for item in api.artifacts(run)
                 if item.get("expired") is False and item.get("size_in_bytes", 0) > 0]
        matched = expected in names
        known_pair = any(re.fullmatch(r"api-compatibility-[0-9a-f]{40}-[0-9a-f]{64}-"
                                     + str(run["run_attempt"]), name) for name in names)
        if run["status"] != "completed" and (matched or not known_pair):
            pending_ids.append(run["id"])
        if matched:
            matches.append(run)
    latest = max(matches, key=lambda run: run["id"], default=None)
    if latest is not None:
        # A newer run may still be resolving its API digest. Wait rather than
        # approving an old success or rejecting an explicit retry too early.
        if any(run_id > latest["id"] for run_id in pending_ids) or latest["status"] != "completed":
            return "pending"
        return "success" if latest["conclusion"] == "success" else "failure"
    return "pending" if pending_ids else "missing"


def verify(repo, source_sha, workflow_sha, backend_image, wait_seconds, api=None,
           clock=time.monotonic, sleep=time.sleep):
    check_inputs(repo, [source_sha, workflow_sha])
    if any(part in (".", "..") for part in repo.split("/")):
        raise ValueError("Invalid repository path.")
    if not re.fullmatch(re.escape(BACKEND) + r"@sha256:[0-9a-f]{64}", backend_image):
        raise ValueError("An immutable quizproject backend image is required.")
    if not 0 <= wait_seconds <= 1500:
        raise ValueError("Compatibility wait must be between 0 and 1500 seconds.")
    api = api or GitHub(repo)
    deadline = clock() + wait_seconds
    dispatched = False
    while True:
        state = status(api, repo, source_sha, workflow_sha, backend_image)
        if state == "success":
            print(f"Verified frontend {source_sha} against {backend_image}.")
            return
        if state == "failure":
            raise RuntimeError("Production blocked: the latest browser check for this API digest failed.")
        if clock() >= deadline:
            raise RuntimeError("Production blocked: no successful browser check for this API digest.")
        if state == "missing" and not dispatched:
            api.dispatch(source_sha, workflow_sha, backend_image)
            dispatched = True
            print("Dispatched browser checks against the running API image.", flush=True)
        print("Waiting for frontend/API compatibility checks.", flush=True)
        sleep(min(10, max(0, deadline - clock())))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--workflow-sha", required=True)
    parser.add_argument("--backend-image", required=True)
    parser.add_argument("--wait-seconds", type=int, default=900)
    args = parser.parse_args()
    verify(args.repo, args.source_sha, args.workflow_sha, args.backend_image, args.wait_seconds)


if __name__ == "__main__":
    main()
