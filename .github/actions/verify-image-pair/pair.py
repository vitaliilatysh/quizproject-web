"""Resolve signed images and bind browser evidence to two immutable artifacts."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.request

BACKEND = "ghcr.io/vitaliilatysh/quizproject"
FRONTEND = BACKEND + "-web"


def immutable(image, repository):
    if not re.fullmatch(re.escape(repository) + r"@sha256:[0-9a-f]{64}", image):
        raise ValueError("Expected an immutable image in " + repository)
    return image


def proof_name(backend, frontend, harness, attempt):
    immutable(backend, BACKEND)
    immutable(frontend, FRONTEND)
    if not re.fullmatch(r"[0-9a-f]{40}", harness) or not re.fullmatch(r"[1-9][0-9]*", str(attempt)):
        raise ValueError("Invalid harness revision or run attempt")
    return f"image-pair-{backend.rsplit(':', 1)[1]}-{frontend.rsplit(':', 1)[1]}-{harness}-{attempt}"


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def docker(*args):
    return command("docker", "--host=unix:///var/run/docker.sock", *args)


def resolve(image, repository):
    if not re.fullmatch(re.escape(repository) + r"(?:@sha256:[0-9a-f]{64}|:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})", image):
        raise ValueError("Unexpected image reference")
    digest = command("skopeo", "inspect", "--no-tags", "--format", "{{.Digest}}", "docker://" + image)
    pinned = immutable(repository + "@" + digest, repository)
    if "@" in image and image != pinned:
        raise ValueError("Registry returned a different digest")
    owner_repo = repository.removeprefix("ghcr.io/")
    subprocess.run(["cosign", "verify", "--certificate-oidc-issuer",
                    "https://token.actions.githubusercontent.com", "--certificate-identity-regexp",
                    r"^https://github.com/" + re.escape(owner_repo)
                    + r"/\.github/workflows/container\.yml@refs/heads/(main|master)$", pinned],
                   check=True, stdout=subprocess.DEVNULL)
    docker("pull", pinned)
    return pinned


def github(path):
    request = urllib.request.Request("https://api.github.com/repos/" + os.environ["GITHUB_REPOSITORY"] + "/" + path,
                                     headers={"Authorization": "Bearer " + os.environ["GH_TOKEN"],
                                              "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def reusable(run, artifacts, backend, frontend, harness, repo):
    # The caller's release-candidate selector additionally binds this run to
    # the unchanged squash tree and its checked OCI artifact.
    if not (run.get("path") == ".github/workflows/container.yml"
            and (run.get("head_repository") or {}).get("full_name") == repo
            and run.get("event") in ("pull_request", "push", "workflow_dispatch")
            and run.get("status") == "completed" and run.get("conclusion") == "success"):
        return False
    expected = proof_name(backend, frontend, harness, run["run_attempt"])
    return any(item.get("name") == expected and item.get("expired") is False
               and item.get("size_in_bytes", 0) > 0 for item in artifacts)


def output(**values):
    with open(os.environ["GITHUB_OUTPUT"], "a") as target:
        for key, value in values.items():
            target.write(f"{key}={value}\n")


def prepare():
    frontend = resolve(os.environ["PAIR_FRONTEND"], FRONTEND)
    source = docker("inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.revision"}}', frontend)
    if not re.fullmatch(r"[0-9a-f]{40}", source):
        raise ValueError("Frontend image has no source revision")
    backend = os.environ["PAIR_BACKEND"]
    if os.environ["PAIR_ARCHIVE_ID"]:
        immutable(backend, BACKEND)
        if not re.fullmatch(r"[0-9a-f]{40}", os.environ["PAIR_SOURCE"]):
            raise ValueError("Archive source revision is required")
    else:
        backend = resolve(backend, BACKEND)
    harness = os.environ["PAIR_HARNESS"]
    name = proof_name(backend, frontend, harness, os.environ["GITHUB_RUN_ATTEMPT"])
    cache = os.environ["PAIR_CACHE_RUN"]
    reused = False
    if cache:
        if not re.fullmatch(r"[1-9][0-9]*", cache):
            raise ValueError("Invalid candidate run")
        run = github("actions/runs/" + cache)
        artifacts = github(f"actions/runs/{cache}/artifacts?per_page=100")["artifacts"]
        reused = reusable(run, artifacts, backend, frontend, harness, os.environ["GITHUB_REPOSITORY"])
    record = Path(os.environ["RUNNER_TEMP"]) / "image-pair.json"
    record.write_text(json.dumps({"backend_image": backend, "frontend_image": frontend,
                                 "frontend_sha": source, "harness_sha": harness,
                                 "run_id": os.environ["GITHUB_RUN_ID"],
                                 "run_attempt": os.environ["GITHUB_RUN_ATTEMPT"],
                                 "reused_from": cache if reused else None}) + "\n")
    output(backend_image=backend, frontend_image=frontend, frontend_sha=source,
           proof_name=name, reused=str(reused).lower())


def load_archive():
    archive = "oci-archive:" + os.environ["RUNNER_TEMP"] + "/release-image/release-image.tar"
    raw = subprocess.check_output(["skopeo", "inspect", "--raw", archive])
    expected = immutable(os.environ["PAIR_BACKEND"], BACKEND).split("@", 1)[1]
    if "sha256:" + hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("OCI archive digest does not match the release candidate")
    config = json.loads(command("skopeo", "inspect", "--config", "--override-os", "linux",
                                "--override-arch", "amd64", archive))
    source = os.environ["PAIR_SOURCE"]
    if config.get("config", {}).get("Labels", {}).get("org.opencontainers.image.revision") != source:
        raise ValueError("OCI archive source does not match the release candidate")
    target = os.environ["RUNNER_TEMP"] + "/image-pair-api.tar"
    command("skopeo", "copy", "--override-os", "linux", "--override-arch", "amd64",
            archive, "docker-archive:" + target + ":quiz-api-pair:verified")
    docker("load", "--input", target)
    if docker("inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.revision"}}',
              "quiz-api-pair:verified") != source:
        raise ValueError("Loaded API image has a different source revision")


if __name__ == "__main__":
    import sys
    {"prepare": prepare, "load": load_archive}[sys.argv[1]]()
