#!/usr/bin/env python3
"""Files each test that flaked on main as a GitHub issue, and asks LabsBox to deflake new ones.

ci3's parallelize runs this after every test run, with the file its run_test_cmd appends a FLAKED
line to (--post-comment means a CI run). On a main run, each flaked command gets one open issue
labeled flaky-test (and claudebox, so LabsBox may manage it), found by a marker built from the
command, and a comment per flake. A new issue is also labeled deflake-wanted, assigned to its
suspect (ci_owners.py), and pinged in Slack. While any open issue has that label, each main run with
a flake dispatches .github/workflows/flake-deflake.yml, which starts a LabsBox session that takes
every deflake-wanted issue, so a failed dispatch is retried. A flake never fails the build, and
neither does this.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys

sys.dont_write_bytecode = True  # ci3 runs this directly: no __pycache__ in the checkout
import ci_owners  # noqa: E402

# run_test_cmd writes the line without echo -e: its colors stay literal "\033[...m" text, while the
# log link, made with echo -e, holds real escapes.
ANSI_RE = re.compile(r"(?:\x1b|\\033|\\e|\\x1b)\[[0-9;]*m")
# ci_term_link wraps the log URL in an OSC 8 hyperlink: ESC ]8;;URL BEL text ESC ]8;; BEL.
LINK_RE = re.compile(r"\x1b\]8;;([^\x07\x1b]*)(?:\x07|\x1b\\)(.*?)\x1b\]8;;(?:\x07|\x1b\\)")
FLAKE_RE = re.compile(r"^FLAKED(?: \((?P<log>\S+)\))?: (?P<cmd>.+?) \(\d+s\) \(code: \d+\)")
LABEL = "flaky-test"
WANTED = "deflake-wanted"


def parse_flakes(text):
    """The flaked commands, each with the log of its failed attempt, in file order."""
    flakes = []
    for line in text.splitlines():
        line = ANSI_RE.sub("", LINK_RE.sub(r"\1", line)).strip()
        if match := FLAKE_RE.match(line):
            flakes.append({"cmd": match["cmd"], "log": match["log"]})
    return flakes


def marker(cmd):
    return f"<!-- flaky-test:{hashlib.sha256(cmd.encode()).hexdigest()[:16]} -->"


def run_gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout


def file_flakes(flakes, env, gh):
    repo = env["GITHUB_REPOSITORY"]
    run = f"https://github.com/{repo}/actions/runs/{env['RUN_ID']}" if env.get("RUN_ID") else "unknown"
    occurrence = lambda flake: f"Run: {run}\nCommit: {env.get('COMMIT_HASH', 'unknown')}\nLog: {flake['log'] or 'none'}"
    issues = json.loads(gh("issue", "list", "-R", repo, "--label", LABEL, "--state", "open",
                           "--limit", "500", "--json", "number,body,labels"))
    by_marker = {m: issue["number"] for issue in issues for m in re.findall(r"<!-- flaky-test:\w+ -->", issue["body"])}
    pending = any(label["name"] == WANTED for issue in issues for label in issue.get("labels", []))
    created = 0
    for cmd in dict.fromkeys(flake["cmd"] for flake in flakes):
        flake = next(f for f in flakes if f["cmd"] == cmd)
        if number := by_marker.get(marker(cmd)):
            gh("issue", "comment", str(number), "-R", repo, "--body", f"Flaked again on main.\n\n{occurrence(flake)}")
            print(f"flaky-test #{number}: {cmd}")
            continue
        if created == 0:
            ci_owners.create_labels(repo, ((LABEL, "d93f0b"), (WANTED, "fbca04")), gh)
        body = (f"{marker(cmd)}\nThis test failed on main and passed when ci3 retried it.\n\n"
                f"```\n{cmd}\n```\n\n{occurrence(flake)}\n\n"
                "Rerun it from the repository root with the command above. Each later flake on main adds a comment.")
        url = gh("issue", "create", "-R", repo, "--title", f"Flaky test: {cmd[-200:]}", "--body", body,
                 "--label", LABEL, "--label", WANTED, "--label", ci_owners.LABSBOX_LABEL[0]).strip()
        print(f"flaky-test {url}: {cmd}")
        created += 1
        report_owner(repo, url, cmd, flake, env, gh)
    if created or pending:
        gh("workflow", "run", "flake-deflake.yml", "-R", repo, "--ref", "main")


def report_owner(repo, url, cmd, flake, env, gh):
    """Assigns the new issue and pings its suspect. A failure here leaves the issue unassigned."""
    try:
        suspect = ci_owners.flake_suspect(repo, cmd, env.get("COMMIT_HASH"), gh)
        if suspect:
            ci_owners.assign(repo, url.rsplit("/", 1)[-1], suspect, gh)
        ci_owners.post_slack(f"{ci_owners.mention(suspect)}: `{cmd}` flaked on main and passed on retry. "
                             f"Assigned: {url}\nLog: {flake['log'] or 'none'}", env)
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        print(f"process_flake_log: could not assign {url}: {getattr(error, 'stderr', '') or error}", file=sys.stderr)


def main(argv, env=os.environ, gh=run_gh):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("flakes_file")
    parser.add_argument("--post-comment", action="store_true", help="a CI run (ci3 names the flag)")
    args = parser.parse_args(argv)
    try:
        with open(args.flakes_file) as f:
            flakes = parse_flakes(f.read())
    except FileNotFoundError:
        flakes = []
    for flake in flakes:
        print(f"FLAKED: {flake['cmd']}")
    if not flakes or not args.post_comment or env.get("REF_NAME") != "main":
        return 0
    try:
        file_flakes(flakes, env, gh)
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        detail = getattr(error, "stderr", "") or error
        print(f"process_flake_log: could not file the flakes: {detail}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
