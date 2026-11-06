"""Tests for file_main_failures.py, against a fake gh and Slack. Run: scripts/run_test.sh flake-log"""
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_owners  # noqa: E402
import file_main_failures as f  # noqa: E402
from process_flake_log_test import SlackCase  # noqa: E402

SDK = "scripts/run_test.sh packages/sdk test/a.test.ts"
CORE = "scripts/run_test.sh packages/core typecheck"
MAIN = {"GITHUB_REPOSITORY": "o/r", "RUN_ID": "7", "COMMIT_HASH": "abc1234567890"}
STARTED = "2026-11-06T10:00:00Z"
# Two pages of the combined status, as gh --paginate --slurp prints them: two tests that failed in
# this attempt, beside a pass, ci3's own job status, another check, and a failure from an earlier
# attempt.
STATUSES = [
    {"statuses": [
        {"context": f"ci/{SDK}", "state": "failure", "target_url": "http://ci.aztec-labs.com/l1", "created_at": "2026-11-06T10:05:00Z"},
        {"context": "ci/scripts/run_test.sh graph-check", "state": "success", "target_url": None, "created_at": "2026-11-06T10:06:00Z"},
        {"context": "ci/x-full", "state": "failure", "target_url": "http://ci.aztec-labs.com/l0", "created_at": "2026-11-06T10:30:00Z"},
    ]},
    {"statuses": [
        {"context": f"ci/{CORE}", "state": "failure", "target_url": "http://ci.aztec-labs.com/l2", "created_at": "2026-11-06T10:07:00Z"},
        {"context": "deploy", "state": "failure", "target_url": None, "created_at": "2026-11-06T10:08:00Z"},
        {"context": "ci/scripts/run_test.sh packages/sdk test/old.test.ts", "state": "failure",
         "target_url": "http://ci.aztec-labs.com/l9", "created_at": "2026-11-06T09:00:00Z"},
    ]},
]


class FakeGh:
    """GitHub, where commit abc1234567890 is alice's."""

    def __init__(self, statuses=STATUSES, issues=(), fail=False):
        self.statuses, self.issues, self.fail, self.calls = statuses, list(issues), fail, []

    def __call__(self, *args):
        self.calls.append(args)
        if self.fail:
            raise subprocess.CalledProcessError(1, "gh", stderr="HTTP 403")
        if args[:2] == ("api", "--paginate"):
            return json.dumps(self.statuses)
        if args[:2] == ("api", "repos/o/r/actions/runs/7"):
            return json.dumps({"run_started_at": STARTED})
        if args[:2] == ("api", "repos/o/r/commits/abc1234567890"):
            return json.dumps({"author": {"login": "alice"}})
        if args[:2] == ("issue", "list"):
            return json.dumps(self.issues)
        if args[:2] == ("issue", "create"):
            return f"https://github.com/o/r/issues/{20 + len(self.named('issue', 'create'))}\n"
        return ""

    def named(self, *prefix):
        return [call for call in self.calls if call[: len(prefix)] == prefix]


class FileMainFailuresTest(SlackCase):
    def test_opens_an_assigned_issue_per_failed_test_and_pings_the_author_once(self):
        gh = FakeGh()
        self.assertEqual(f.main(MAIN, gh), 0)
        created = gh.named("issue", "create")
        self.assertEqual([call[call.index("--title") + 1] for call in created],
                         [f"Test failed on main: {SDK}", f"Test failed on main: {CORE}"])
        body = created[0][created[0].index("--body") + 1]
        self.assertIn(f.marker(SDK), body)
        self.assertIn("Log: http://ci.aztec-labs.com/l1", body)
        self.assertIn("claudebox", created[0])
        self.assertEqual(
            [call[3] for call in gh.named("api", "-X", "POST")],
            ["repos/o/r/issues/21/assignees", "repos/o/r/issues/22/assignees"],
        )
        self.assertEqual(len(self.posts), 1)
        self.assertTrue(self.posts[0].startswith("<@UALICE>: 2 test(s) failed on main at abc1234567"))
        self.assertIn("https://github.com/o/r/issues/22", self.posts[0])

    def test_comments_on_an_open_issue_without_a_ping(self):
        gh = FakeGh(issues=[{"number": 3, "body": f.marker(SDK)}, {"number": 4, "body": f.marker(CORE)}])
        f.main(MAIN, gh)
        self.assertEqual([call[2] for call in gh.named("issue", "comment")], ["3", "4"])
        self.assertEqual(gh.named("issue", "create"), [])
        self.assertEqual(self.posts, [])

    def test_files_nothing_when_no_test_failed(self):
        gh = FakeGh(statuses=[{"statuses": []}])
        f.main(MAIN, gh)
        self.assertEqual(gh.named("issue"), [])
        self.assertEqual(self.posts, [])

    def test_a_gh_failure_does_not_fail_the_job(self):
        self.assertEqual(f.main(MAIN, FakeGh(fail=True)), 0)


class TestPathTest(unittest.TestCase):
    def test_finds_the_test_file_of_each_command_form(self):
        for cmd, want in (
            (SDK, "packages/sdk/test/a.test.ts"),
            ("scripts/run_test.sh packages/web-wallet e2e/bridge/deposit.spec.ts:123", "packages/web-wallet/e2e/bridge/deposit.spec.ts"),
            ("METADATA_TWO_ROLLUP=1 scripts/run_test.sh packages/front-core test/e2e/metadataSettlement.e2e.ts -t a",
             "packages/front-core/test/e2e/metadataSettlement.e2e.ts"),
            (":ISOLATE=1:NET=1:TIMEOUT=1800s scripts/run_test.sh packages/front-core v5-migration", None),
            (CORE, None),
            ("scripts/run_test.sh graph-check", None),
        ):
            self.assertEqual(ci_owners.test_path(cmd), want, cmd)


if __name__ == "__main__":
    unittest.main()
