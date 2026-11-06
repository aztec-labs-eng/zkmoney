#!/usr/bin/env python3
"""Hands each test that flaked on a main CI run to .github/workflows/file-flakes.yml.

ci3's parallelize calls this after a test run (docs/conventions/test-all.md#flaky-tests). The build
instance has no tracker credentials, so a GitHub runner files the flakes. This never fails the build.
"""
import argparse
import json
import os
import re
import subprocess
import sys

# run_test_cmd writes the line without echo -e: its colors stay literal "\033[...m" text, while the
# log link, made with echo -e, holds real escapes.
ANSI_RE = re.compile(r"(?:\x1b|\\033|\\e|\\x1b)\[[0-9;]*m")
# ci_term_link wraps the log URL in an OSC 8 hyperlink: ESC ]8;;URL BEL text ESC ]8;; BEL.
LINK_RE = re.compile(r"\x1b\]8;;([^\x07\x1b]*)(?:\x07|\x1b\\)(.*?)\x1b\]8;;(?:\x07|\x1b\\)")
FLAKE_RE = re.compile(r"^FLAKED(?: \((?P<log>\S+)\))?: (?P<cmd>.+?) \(\d+s\) \(code: \d+\)")
INPUT_LIMIT = 60000  # a workflow_dispatch input holds at most 65535 characters


def parse_flakes(text):
    """The flaked commands, each with the log of its failed attempt, in file order."""
    flakes = []
    for line in text.splitlines():
        line = ANSI_RE.sub("", LINK_RE.sub(r"\1", line)).strip()
        if match := FLAKE_RE.match(line):
            flakes.append({"cmd": match["cmd"], "log": match["log"]})
    return flakes


def run_gh(*args):
    return subprocess.run(["gh", *args], capture_output=True, text=True, check=True).stdout


def hand_off(flakes, env, gh):
    """Dispatches file-flakes.yml with each flaked command once, in as many runs as their inputs need."""
    first = {}
    for flake in flakes:
        first.setdefault(flake["cmd"], flake)
    batches = [[]]
    for flake in first.values():
        if batches[-1] and len(json.dumps(batches[-1] + [flake])) > INPUT_LIMIT:
            batches.append([])
        batches[-1].append(flake)
    for batch in batches:
        gh("workflow", "run", "file-flakes.yml", "-R", env["GITHUB_REPOSITORY"], "--ref", "main",
           "-f", f"flakes={json.dumps(batch)}", "-f", f"commit={env.get('COMMIT_HASH', '')}",
           "-f", f"run_id={env.get('RUN_ID', '')}")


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
        hand_off(flakes, env, gh)
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        detail = getattr(error, "stderr", "") or error
        print(f"process_flake_log: could not hand off the flakes: {detail}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
