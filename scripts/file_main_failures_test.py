"""Tests for file_main_failures.py, against a fake GitHub, Linear and Slack. Run: scripts/run_test.sh ci-scripts"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_linear  # noqa: E402
import ci_owners  # noqa: E402
import file_main_failures as f  # noqa: E402
from fake_github import FakeGitHub  # noqa: E402
from fake_linear import FakeLinear  # noqa: E402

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


class FileMainFailuresTest(unittest.TestCase):
    """Records Slack posts instead of sending them. alice is in the people map."""

    def setUp(self):
        self.posts = []
        patches = {"post_slack": lambda text, env: self.posts.append(text),
                   "people": lambda: {"alice": {"slack": "UALICE", "linear": "lin-alice"}}}
        for name, fake in patches.items():
            real = getattr(ci_owners, name)
            setattr(ci_owners, name, fake)
            self.addCleanup(setattr, ci_owners, name, real)

    def test_files_each_test_that_failed_in_this_attempt_for_the_commits_author(self):
        linear = FakeLinear()
        self.assertEqual(f.main(MAIN, github(), linear), 0)
        issues = linear.opened()
        self.assertEqual([i["description"].endswith(f"`{ci_linear.marker(c)}`") for i, c in zip(issues, (SDK, CORE))], [True, True])
        self.assertEqual([(i["labels"], i["assignee"]) for i in issues], [(["test-failure"], "lin-alice")] * 2)
        self.assertEqual(len(self.posts), 1)
        self.assertTrue(self.posts[0].startswith("<@UALICE>"))
        self.assertTrue(all(i["url"] in self.posts[0] for i in issues))

    def test_a_failure_of_a_test_with_an_open_issue_only_comments_on_it(self):
        linear = FakeLinear(issues=[{"description": ci_linear.marker(SDK)},
                                    {"description": ci_linear.marker(CORE), "state": "completed"}])
        f.main(MAIN, github(), linear)
        self.assertEqual([len(i["comments"]) for i in linear.issues[:2]], [1, 0])
        self.assertEqual([i["title"] for i in linear.opened()], [f"Test failed on main: {CORE}"])

    def test_files_nothing_when_no_test_failed(self):
        linear = FakeLinear()
        f.main(MAIN, github(statuses=[]), linear)
        self.assertEqual((linear.issues, self.posts), ([], []))

    def test_a_refused_assignment_still_files_every_failure_and_pings(self):
        linear = FakeLinear(fail=lambda text: "issueUpdate(" in text)
        f.main(MAIN, github(), linear)
        self.assertEqual((len(linear.opened()), len(self.posts)), (2, 1))

    def test_a_github_or_linear_failure_does_not_fail_the_job(self):
        for gh, linear in ((github(fail=True), FakeLinear()), (github(), FakeLinear(fail=True))):
            self.assertEqual(f.main(MAIN, gh, linear), 0)


if __name__ == "__main__":
    unittest.main()
