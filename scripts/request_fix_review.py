#!/usr/bin/env python3
"""Requests a review of a LabsBox fix PR from the assignees of the CI issues it fixes.

If GitHub refuses the request, a PR comment mentions them instead. It never fails the job.
"""
import json
import os
import re
import subprocess
import sys

import ci_linear
import ci_owners

# The magic words Linear's GitHub integration reads.
FIXES_RE = re.compile(r"\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|complete[sd]?)\s+(ZKM-\d+)\b", re.IGNORECASE)
MARKER = "<!-- request-fix-review -->"


def run_gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout


def reviewers(body, author, query):
    """The GitHub logins of the assignees of the CI issues the body fixes, without the PR's author."""
    logins = {person.get("linear"): login for login, person in ci_owners.people().items()}
    names = []
    for identifier in dict.fromkeys(match.upper() for match in FIXES_RE.findall(body or "")):
        try:
            issue = ci_linear.issue(identifier, query)
        except ValueError:
            continue  # a mistyped identifier
        if issue and ci_linear.is_ci_issue(issue) and (name := logins.get(issue["assignee"])) and name != author:
            names.append(name)
    return list(dict.fromkeys(names))


def request(env, gh, query):
    repo, pr = env["GITHUB_REPOSITORY"], env["PR_NUMBER"]
    names = reviewers(env.get("PR_BODY"), env.get("PR_AUTHOR"), query)
    if not names:
        print("request_fix_review: the PR fixes no assigned CI issue")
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


def main(env=os.environ, gh=run_gh, query=None):
    try:
        request(env, gh, query or ci_linear.linear(env))
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"request_fix_review: {getattr(error, 'stderr', '') or error}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
