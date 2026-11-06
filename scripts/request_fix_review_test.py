"""Tests for request_fix_review.py, against a fake GitHub and Linear. Run: scripts/run_test.sh flake-log"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_owners  # noqa: E402
import request_fix_review as r  # noqa: E402
from fake_github import FakeGitHub  # noqa: E402
from fake_linear import FakeLinear  # noqa: E402

CI = "`ci-test:0123456789abcdef`"
# ZKM-1 is a flake assigned to alice, ZKM-2 a failure assigned to bob, ZKM-3 a CI issue assigned to
# someone outside the people map, and ZKM-4 an issue CI did not file.
ISSUES = [
    {"identifier": "ZKM-1", "description": f"flake\n\n{CI}", "assignee": "lin-alice"},
    {"identifier": "ZKM-2", "description": f"failure\n\n{CI}", "assignee": "lin-bob"},
    {"identifier": "ZKM-3", "description": f"failure\n\n{CI}", "assignee": "lin-carol"},
    {"identifier": "ZKM-4", "description": "a feature", "assignee": "lin-alice"},
]
BODY = "Fixes ZKM-1, and closes zkm-2.\n\nAlso fixes ZKM-3, ZKM-4, ZKM-77 (no such issue). Fixes ZKM-1 again."
ENV = {"GITHUB_REPOSITORY": "o/r", "PR_NUMBER": "9", "PR_AUTHOR": "labsbox[bot]", "PR_BODY": BODY}


class RequestFixReviewTest(unittest.TestCase):
    def setUp(self):
        real = ci_owners.people
        ci_owners.people = lambda: {"alice": {"linear": "lin-alice"}, "bob": {"linear": "lin-bob"}}
        self.addCleanup(setattr, ci_owners, "people", real)

    def test_picks_the_assignees_of_each_fixed_ci_issue(self):
        for body, author, want in (
            (BODY, "labsbox[bot]", ["alice", "bob"]),
            (BODY, "alice", ["bob"]),
            ("Fixes ZKM-4", "labsbox[bot]", []),
            (None, "labsbox[bot]", []),
        ):
            self.assertEqual(r.reviewers(body, author, FakeLinear(issues=ISSUES)), want, (body, author))

    def test_requests_the_review_or_mentions_the_reviewers_once_when_github_refuses(self):
        gh = FakeGitHub()
        self.assertEqual(r.main(ENV, gh, FakeLinear(issues=ISSUES)), 0)
        self.assertEqual((gh.reviewers, gh.pr_comments), ({9: ["alice", "bob"]}, {}))

        gh = FakeGitHub(fail=lambda args: "repos/o/r/pulls/9/requested_reviewers" in args)
        for _ in range(2):
            self.assertEqual(r.main(ENV, gh, FakeLinear(issues=ISSUES)), 0)
        self.assertEqual(gh.reviewers, {})
        self.assertEqual(len(gh.pr_comments[9]), 1)
        self.assertTrue(gh.pr_comments[9][0].startswith("@alice @bob"))


if __name__ == "__main__":
    unittest.main()
