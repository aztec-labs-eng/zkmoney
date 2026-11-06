"""Tests for file_main_failures.py, against a fake GitHub and Slack. Run: scripts/run_test.sh flake-log"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_owners  # noqa: E402
import file_main_failures as f  # noqa: E402
from fake_github import FakeGitHub  # noqa: E402
from process_flake_log_test import SlackCase  # noqa: E402

SDK = "scripts/run_test.sh packages/sdk test/a.test.ts"
CORE = "scripts/run_test.sh packages/core typecheck"
MAIN = {"GITHUB_REPOSITORY": "o/r", "RUN_ID": "7", "COMMIT_HASH": "abc1234567890"}


def status(context, state="failure", at="2026-11-06T10:05:00Z"):
    return {"context": context, "state": state, "target_url": "http://ci.aztec-labs.com/l", "created_at": at}


# Two tests that failed in this attempt (it started at 10:00), beside a pass, ci3's own job status,
# another check, and a failure from an earlier attempt.
STATUSES = [
    status(f"ci/{SDK}"), status(f"ci/{CORE}"), status("ci/scripts/run_test.sh graph-check", state="success"),
    status("ci/x-full"), status("deploy"), status("ci/scripts/run_test.sh packages/sdk test/old.test.ts", at="2026-11-06T09:00:00Z"),
]


def github(statuses=STATUSES, **kw):
    return FakeGitHub(statuses=statuses, commit_authors={"abc1234567890": "alice"}, **kw)


class FileMainFailuresTest(SlackCase):
    def test_files_each_test_that_failed_in_this_attempt_for_the_commits_author(self):
        gh = github()
        self.assertEqual(f.main(MAIN, gh), 0)
        issues = gh.opened(f.LABEL)
        self.assertEqual([i["body"].splitlines()[0] for i in issues], [ci_owners.marker(SDK), ci_owners.marker(CORE)])
        self.assertEqual([i["assignees"] for i in issues], [["alice"], ["alice"]])
        self.assertTrue(all("claudebox" in i["labels"] for i in issues))
        self.assertEqual(len(self.posts), 1)
        self.assertTrue(self.posts[0].startswith("<@UALICE>"))
        self.assertTrue(all(f"/issues/{i['number']}" in self.posts[0] for i in issues))

    def test_a_failure_of_a_test_with_an_open_issue_of_either_kind_only_comments_on_it(self):
        gh = github(issues=[{"number": 3, "body": ci_owners.marker(SDK), "labels": [f.LABEL]},
                            {"number": 4, "body": ci_owners.marker(CORE), "labels": ["flaky-test", "deflake-wanted"]}])
        f.main(MAIN, gh)
        self.assertEqual([len(i["comments"]) for i in gh.issues.values()], [1, 1])
        self.assertEqual((len(gh.issues), self.posts), (2, []))

    def test_files_nothing_when_no_test_failed(self):
        gh = github(statuses=[])
        f.main(MAIN, gh)
        self.assertEqual((gh.issues, self.posts), ({}, []))

    def test_a_refused_assignment_still_files_every_failure_and_pings(self):
        gh = github(fail=lambda args: args[-1].startswith("assignees[]="))
        f.main(MAIN, gh)
        self.assertEqual((len(gh.opened(f.LABEL)), len(self.posts)), (2, 1))

    def test_a_github_failure_does_not_fail_the_job(self):
        self.assertEqual(f.main(MAIN, github(fail=True)), 0)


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
