#!/usr/bin/env python3
"""Requests a review of a LabsBox fix PR from the assignees of the CI issues it fixes.

If GitHub refuses the request, a PR comment mentions them instead. It never fails the job.
"""
import json
import os
import re
import subprocess
import sys

FIXES_RE = re.compile(r"\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+#(\d+)\b", re.IGNORECASE)
CI_LABELS = {"flaky-test", "test-failure"}
MARKER = "<!-- request-fix-review -->"


def run_gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout


def reviewers(repo, body, author, gh):
    """The assignees of the CI issues the body fixes, without the PR's author."""
    names = []
    for number in dict.fromkeys(FIXES_RE.findall(body or "")):
        try:
            issue = json.loads(gh("api", f"repos/{repo}/issues/{number}"))
        except subprocess.CalledProcessError:
            continue  # a mistyped number
        if "pull_request" in issue or not CI_LABELS & {label["name"] for label in issue["labels"]}:
            continue
        names += [user["login"] for user in issue.get("assignees") or [] if user["login"] != author]
    return list(dict.fromkeys(names))


def request(env, gh):
    repo, pr = env["GITHUB_REPOSITORY"], env["PR_NUMBER"]
    names = reviewers(repo, env.get("PR_BODY"), env.get("PR_AUTHOR"), gh)
    if not names:
        print("request_fix_review: the PR fixes no assigned flaky-test or test-failure issue")
        return
    try:
        gh("api", "-X", "POST", f"repos/{repo}/pulls/{pr}/requested_reviewers",
           *[arg for name in names for arg in ("-f", f"reviewers[]={name}")])
        print(f"request_fix_review: requested {', '.join(names)}")
    except subprocess.CalledProcessError as error:
        print(f"request_fix_review: review request refused: {error.stderr}", file=sys.stderr)
        comments = json.loads(gh("api", f"repos/{repo}/issues/{pr}/comments"))
        if any(MARKER in comment["body"] for comment in comments):
            return  # an earlier event already mentioned them
        mentions = " ".join(f"@{name}" for name in names)
        gh("api", "-X", "POST", f"repos/{repo}/issues/{pr}/comments",
           "-f", f"body={mentions}: this LabsBox PR fixes a CI issue assigned to you. Please review it.\n\n{MARKER}")


def main(env=os.environ, gh=run_gh):
    try:
        request(env, gh)
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"request_fix_review: {getattr(error, 'stderr', '') or error}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
