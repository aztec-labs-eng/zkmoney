#!/usr/bin/env python3
"""Files the flakes of a main CI run in Linear, and asks LabsBox to deflake new ones.

.github/workflows/file-flakes.yml runs this with the flakes that scripts/process_flake_log.py handed
off (docs/conventions/test-all.md#flaky-tests). This never fails the job.
"""
import json
import os
import subprocess
import sys

import ci_linear
import ci_owners

LABELS = ("flaky-test", ci_linear.WANTED)


def run_gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout


def file_flakes(env, gh, query):
    repo, sha = env["GITHUB_REPOSITORY"], env.get("COMMIT_HASH")
    run = f"https://github.com/{repo}/actions/runs/{env['RUN_ID']}" if env.get("RUN_ID") else "unknown"
    created = 0
    for flake in json.loads(env["FLAKES"]):
        cmd = flake["cmd"]
        occurrence = f"Run: {run}\nCommit: {sha or 'unknown'}\nLog: {flake.get('log') or 'none'}"
        if issue := ci_linear.find(cmd, query):
            ci_linear.comment(issue, f"Flaked on main.\n\n{occurrence}", query)
            print(f"{issue['identifier']}: {cmd}")
            continue
        body = (f"This test failed on main and passed when ci3 retried it.\n\n```\n{cmd}\n```\n\n{occurrence}\n\n"
                "Rerun it from the repository root with the command above. Each later flake or failure on main "
                "adds a comment.")
        issue, fresh = ci_linear.open_issue(cmd, f"Flaky test: {cmd[-200:]}", body, LABELS, query)
        print(f"{issue['identifier']}: {cmd}")
        if not fresh:
            ci_linear.comment(issue, f"Flaked on main.\n\n{occurrence}", query)
            continue
        created += 1
        report_owner(issue, cmd, flake, repo, sha, env, gh, query)
    if created or ci_linear.deflake_pending(query):
        gh("workflow", "run", "flake-deflake.yml", "-R", repo, "--ref", "main")


def report_owner(issue, cmd, flake, repo, sha, env, gh, query):
    """Assigns the new issue and pings its suspect. A failure here leaves the issue unassigned."""
    try:
        suspect = ci_owners.flake_suspect(repo, cmd, sha, gh)
        if user := ci_owners.linear_user(suspect):
            ci_linear.assign(issue, user, query)
        ci_owners.post_slack(f"{ci_owners.mention(suspect)}: `{cmd}` flaked on main and passed on retry. "
                             f"Assigned: {issue['url']}\nLog: {flake.get('log') or 'none'}", env)
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"file_flakes: could not assign {issue['url']}: {getattr(error, 'stderr', '') or error}", file=sys.stderr)


def main(env=os.environ, gh=run_gh, query=None):
    try:
        file_flakes(env, gh, query or ci_linear.linear(env))
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"file_flakes: could not file the flakes: {getattr(error, 'stderr', '') or error}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
