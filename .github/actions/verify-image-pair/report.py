#!/usr/bin/env python3
"""Summarize native Playwright JSON without changing the browser step's verdict."""
import argparse
import json
import os
from pathlib import Path


def test_cases(suites):
    for suite in suites:
        for spec in suite.get("specs", []):
            yield from spec.get("tests", [])
        yield from test_cases(suite.get("suites", []))


def metrics(report):
    counts = {key: report["stats"][key] for key in ("expected", "flaky", "unexpected", "skipped")}
    if any(type(value) is not int or value < 0 for value in counts.values()):
        raise ValueError("Invalid outcome counts")
    retried = attempts = 0
    for case in test_cases(report["suites"]):
        retries = [result.get("retry", 0) for result in case.get("results", [])]
        if any(type(retry) is not int or retry < 0 for retry in retries):
            raise ValueError("Invalid retry index")
        attempts += sum(retry > 0 for retry in retries)
        retried += any(retry > 0 for retry in retries)
    errors = report.get("errors", [])
    if not isinstance(errors, list):
        raise ValueError("Invalid global errors")
    return {**counts, "retried_tests": retried, "retry_attempts": attempts, "global_errors": len(errors)}


def summarize(path, outcome):
    result = {
        "schema_version": 1,
        "run_id": os.environ.get("GITHUB_RUN_ID"),
        "run_attempt": os.environ.get("GITHUB_RUN_ATTEMPT"),
        "source_sha": os.environ.get("PLAYWRIGHT_SOURCE_SHA"),
        "outcome": outcome,
        "available": False,
        "diagnostics": outcome in ("failure", "cancelled"),
    }
    if outcome == "skipped":
        return {**result, "notice": "Browser tests did not run; no result counts are available."}
    try:
        counts = metrics(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return {**result, "diagnostics": True,
                "notice": "Playwright JSON is missing or invalid; inspect the browser and setup logs."}
    return {**result, **counts, "available": True,
            "diagnostics": result["diagnostics"] or any(counts[key] for key in
                ("flaky", "unexpected", "retry_attempts", "global_errors"))}


def publish(result, directory):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    lines = ["### Playwright", "", f"Browser step: **{result['outcome']}**", ""]
    if result["available"]:
        lines += ["| Result | Count |", "| --- | ---: |"]
        for key, label in [("expected", "Expected"), ("flaky", "Flaky"),
                           ("unexpected", "Unexpected"), ("skipped", "Skipped"),
                           ("retried_tests", "Retried tests"), ("retry_attempts", "Retry attempts"),
                           ("global_errors", "Global errors")]:
            lines.append(f"| {label} | {result[key]} |")
        if result["retry_attempts"]:
            print(f"::warning title=Playwright retries::{result['retried_tests']} test(s) needed "
                  f"{result['retry_attempts']} retry attempt(s). Inspect the diagnostics artifact.")
    else:
        lines.append(result["notice"])
        print("::warning title=Playwright report unavailable::" + result["notice"])
    markdown = "\n".join(lines) + "\n"
    print(markdown)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary).open("a", encoding="utf-8") as stream:
            stream.write(markdown)
    if output := os.environ.get("GITHUB_OUTPUT"):
        with Path(output).open("a", encoding="utf-8") as stream:
            stream.write(f"diagnostics={str(result['diagnostics']).lower()}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    outcome = os.environ.get("PLAYWRIGHT_OUTCOME") or "skipped"
    if outcome not in ("success", "failure", "cancelled", "skipped"):
        parser.error("Unsupported browser step outcome")
    result = summarize(args.report, outcome)
    publish(result, args.report.parent)
    # A failed browser step stays failed. A successful step with broken or
    # contradictory evidence must not be reported as a clean, measured run.
    return int(outcome == "success" and (not result["available"]
               or result["unexpected"] > 0 or result["global_errors"] > 0))


if __name__ == "__main__":
    raise SystemExit(main())
