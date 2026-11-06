#!/usr/bin/env python3
"""Files each test that failed on main as a GitHub issue assigned to its suspect, and pings them.

ci3.yml runs this after a failed run on main. ci3 posts each failed test as a failure commit status
with the context ci/<command> and the log as its URL. Each failed command gets one open issue
labeled test-failure (and claudebox, so LabsBox may manage it), found by a marker built from the
command. A new issue is assigned to the author of the commit (ci_owners.py), and one Slack message
per run pings them with every new issue. A later failure adds a comment. This never fails the job.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

import ci_owners

LABEL = "test-failure"


def marker(cmd):
    return f"<!-- test-failure:{hashlib.sha256(cmd.encode()).hexdigest()[:16]} -->"


def run_gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout


def failed_tests(repo, sha, since, gh):
    """The commands that failed at sha since this run attempt started, each with its log.

    ci3 posts a status only when a test fails, so a failure from an earlier attempt stays the latest
    status of its context. ci3's own ci/<job> statuses name no test command.
    """
    pages = gh("api", "--paginate", "--slurp", f"repos/{repo}/commits/{sha}/status?per_page=100")
    statuses = [status for page in json.loads(pages) for status in page["statuses"]]
    return {status["context"][3:]: status.get("target_url") for status in statuses
            if status["state"] == "failure" and status["context"].startswith("ci/")
            and "scripts/run_test.sh" in status["context"] and status["created_at"] >= since}


def file_failures(env, gh):
    repo, sha = env["GITHUB_REPOSITORY"], env["COMMIT_HASH"]
    since = json.loads(gh("api", f"repos/{repo}/actions/runs/{env['RUN_ID']}"))["run_started_at"]
    failures = failed_tests(repo, sha, since, gh)
    if not failures:
        print("file_main_failures: no ci/ failure statuses, so no test failed")
        return
    run = f"https://github.com/{repo}/actions/runs/{env['RUN_ID']}"
    issues = json.loads(gh("issue", "list", "-R", repo, "--label", LABEL, "--state", "open",
                           "--limit", "500", "--json", "number,body"))
    by_marker = {m: issue["number"] for issue in issues for m in re.findall(r"<!-- test-failure:\w+ -->", issue["body"])}
    suspect = ci_owners.commit_author(repo, sha, gh)
    ci_owners.create_labels(repo, ((LABEL, "b60205"),), gh)
    new = []
    for cmd, log in failures.items():
        occurrence = f"Run: {run}\nCommit: {sha}\nLog: {log or 'none'}"
        if number := by_marker.get(marker(cmd)):
            gh("issue", "comment", str(number), "-R", repo, "--body", f"Failed again on main.\n\n{occurrence}")
            print(f"test-failure #{number}: {cmd}")
            continue
        body = (f"{marker(cmd)}\nThis test failed on main.\n\n```\n{cmd}\n```\n\n{occurrence}\n\n"
                "The issue is assigned to the commit's author. Rerun it from the repository root with the "
                "command above. Each later failure on main adds a comment.")
        url = gh("issue", "create", "-R", repo, "--title", f"Test failed on main: {cmd[-200:]}",
                 "--body", body, "--label", LABEL, "--label", ci_owners.LABSBOX_LABEL[0]).strip()
        print(f"test-failure {url}: {cmd}")
        if suspect:
            ci_owners.assign(repo, url.rsplit("/", 1)[-1], suspect, gh)
        new.append(f"• `{cmd}`: {url} (log: {log or 'none'})")
    if new:
        ci_owners.post_slack(f"{ci_owners.mention(suspect)}: {len(new)} test(s) failed on main at {sha[:10]} "
                             f"({run}). Assigned to you:\n" + "\n".join(new), env)


def main(env=os.environ, gh=run_gh):
    try:
        file_failures(env, gh)
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"file_main_failures: could not file the failures: {getattr(error, 'stderr', '') or error}",
              file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
