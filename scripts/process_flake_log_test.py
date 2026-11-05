"""Tests for process_flake_log.py, against a fake gh. Run: scripts/run_test.sh flake-log"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import process_flake_log as p  # noqa: E402

# As run_test_cmd writes them: literal color codes, and a log link with real escapes.
LINK = "\x1b[38;2;250;217;121m\x1b]8;;http://ci.aztec-labs.com/abc123\x07abc123\x1b]8;;\x07\x1b[0m"
SDK = "scripts/run_test.sh packages/sdk test/a.test.ts"
CORE = "scripts/run_test.sh packages/core typecheck"
FLAKES = (
    "\n"
    f"\\033[38;2;188;109;208mFLAKED\\033[0m ({LINK}): {SDK} (12s) (code: 0) group:g1\n"
    f"\\033[38;2;188;109;208mFLAKED\\033[0m: {CORE} (3s) (code: 1)\n"
    f"\\033[38;2;188;109;208mFLAKED\\033[0m: {CORE} (4s) (code: 1)\n"
)
MAIN = {"REF_NAME": "main", "GITHUB_REPOSITORY": "o/r", "RUN_ID": "7", "COMMIT_HASH": "abc"}


class FakeGh:
    def __init__(self, issues=(), fail=False):
        self.issues, self.fail, self.calls = list(issues), fail, []

    def __call__(self, *args):
        self.calls.append(args)
        if self.fail:
            raise subprocess.CalledProcessError(1, "gh", stderr="HTTP 403")
        if args[:2] == ("issue", "list"):
            return json.dumps(self.issues)
        if args[:2] == ("issue", "create"):
            return "https://github.com/o/r/issues/9\n"
        return ""

    def named(self, *prefix):
        return [call for call in self.calls if call[: len(prefix)] == prefix]


class ProcessFlakeLogTest(unittest.TestCase):
    def run_main(self, env, gh, ci=True):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write(FLAKES)
        self.addCleanup(os.remove, f.name)
        return p.main([f.name, *(["--post-comment"] if ci else [])], env=env, gh=gh)

    def test_parses_the_lines_ci3_writes(self):
        self.assertEqual(
            p.parse_flakes(FLAKES),
            [{"cmd": SDK, "log": "http://ci.aztec-labs.com/abc123"}, {"cmd": CORE, "log": None}, {"cmd": CORE, "log": None}],
        )

    def test_files_nothing_outside_a_main_ci_run(self):
        for env, ci in ((dict(MAIN, REF_NAME="feature"), True), (MAIN, False)):
            gh = FakeGh()
            self.assertEqual(self.run_main(env, gh, ci), 0)
            self.assertEqual(gh.calls, [])

    def test_opens_one_issue_per_new_command_and_requests_one_deflake(self):
        gh = FakeGh()
        self.assertEqual(self.run_main(MAIN, gh), 0)
        created = gh.named("issue", "create")
        self.assertEqual(len(created), 2)
        body = created[0][created[0].index("--body") + 1]
        self.assertIn(p.marker(SDK), body)
        self.assertIn("Run: https://github.com/o/r/actions/runs/7", body)
        self.assertIn("Log: http://ci.aztec-labs.com/abc123", body)
        self.assertIn(p.WANTED, created[0])
        self.assertEqual(gh.named("workflow", "run"), [("workflow", "run", "flake-deflake.yml", "-R", "o/r", "--ref", "main")])

    def test_comments_on_an_open_issue_without_a_new_deflake(self):
        issues = [{"number": 3, "body": f"{p.marker(SDK)}\n..."}, {"number": 4, "body": p.marker(CORE)}]
        gh = FakeGh(issues)
        self.run_main(MAIN, gh)
        self.assertEqual([call[2] for call in gh.named("issue", "comment")], ["3", "4"])
        self.assertEqual(gh.named("issue", "create"), [])
        self.assertEqual(gh.named("workflow", "run"), [])

    def test_retries_the_deflake_while_an_issue_still_waits_for_one(self):
        issues = [{"number": 3, "body": p.marker(SDK), "labels": [{"name": p.WANTED}]}, {"number": 4, "body": p.marker(CORE)}]
        gh = FakeGh(issues)
        self.run_main(MAIN, gh)
        self.assertEqual(gh.named("issue", "create"), [])
        self.assertEqual(len(gh.named("workflow", "run")), 1)

    def test_a_gh_failure_does_not_fail_the_build(self):
        self.assertEqual(self.run_main(MAIN, FakeGh(fail=True)), 0)

    def test_a_gh_that_cannot_start_does_not_fail_the_build(self):
        def missing(*args):
            raise FileNotFoundError("gh")

        self.assertEqual(self.run_main(MAIN, missing), 0)


if __name__ == "__main__":
    unittest.main()
