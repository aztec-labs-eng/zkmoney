#!/usr/bin/env python3
"""Files each test that failed on main in Linear, assigned to the commit's author.

ci3.yml calls this after a failed run on main (docs/conventions/test-all.md#flaky-tests). It never
fails the job.
"""
import json
import os
import subprocess
import sys

import ci_linear
import ci_owners

LABELS = ("test-failure",)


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


def file_failures(env, gh, query):
    repo, sha = env["GITHUB_REPOSITORY"], env["COMMIT_HASH"]
    since = json.loads(gh("api", f"repos/{repo}/actions/runs/{env['RUN_ID']}"))["run_started_at"]
    failures = failed_tests(repo, sha, since, gh)
    if not failures:
        print("file_main_failures: no ci/ failure statuses, so no test failed")
        return
    run = f"https://github.com/{repo}/actions/runs/{env['RUN_ID']}"
    suspect = ci_owners.commit_author(repo, sha, gh)
    user = ci_owners.linear_user(suspect)
    new = []
    for cmd, log in failures.items():
        occurrence = f"Run: {run}\nCommit: {sha}\nLog: {log or 'none'}"
        if issue := ci_linear.find(cmd, query):
            ci_linear.comment(issue, f"Failed on main.\n\n{occurrence}", query)
            print(f"{issue['identifier']}: {cmd}")
            continue
        body = (f"This test failed on main.\n\n```\n{cmd}\n```\n\n{occurrence}\n\n"
                "The issue is assigned to the commit's author. Rerun it from the repository root with the "
                "command above. Each later flake or failure on main adds a comment.")
        issue, fresh = ci_linear.open_issue(cmd, f"Test failed on main: {cmd[-200:]}", body, LABELS, query)
        print(f"{issue['identifier']}: {cmd}")
        if not fresh:
            ci_linear.comment(issue, f"Failed on main.\n\n{occurrence}", query)
            continue
        if user:
            try:
                ci_linear.assign(issue, user, query)
            except (OSError, ValueError) as error:
                print(f"file_main_failures: could not assign {issue['url']}: {error}", file=sys.stderr)
        new.append(f"• `{cmd}`: {issue['url']} (log: {log or 'none'})")
    if new:
        ci_owners.post_slack(f"{ci_owners.mention(suspect)}: {len(new)} test(s) failed on main at {sha[:10]} "
                             f"({run}). Assigned to you:\n" + "\n".join(new), env)


def main(env=os.environ, gh=run_gh, query=None):
    try:
        file_failures(env, gh, query or ci_linear.linear(env))
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"file_main_failures: could not file the failures: {getattr(error, 'stderr', '') or error}",
              file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
