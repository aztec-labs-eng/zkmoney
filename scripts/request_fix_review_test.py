"""Tests for request_fix_review.py, against a fake GitHub. Run: scripts/run_test.sh flake-log"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import request_fix_review as r  # noqa: E402
from fake_github import FakeGitHub  # noqa: E402

# #3 is a flake assigned to alice, #4 a failure assigned to bob and alice, #5 an unrelated issue
# assigned to carol, #6 a PR, and #9 the LabsBox fix PR.
ISSUES = [
    {"number": 3, "labels": ["flaky-test"], "assignees": ["alice"]},
    {"number": 4, "labels": ["test-failure"], "assignees": ["bob", "alice"]},
    {"number": 5, "labels": ["bug"], "assignees": ["carol"]},
    {"number": 6, "labels": ["flaky-test"], "assignees": ["dave"], "pull_request": {}},
    {"number": 9, "labels": ["claudebox"]},
]
BODY = "Fixes #3, and closes #4.\n\nAlso fixes #5, #77 (no such issue), and resolves #6. Fixes #3 again."
ENV = {"GITHUB_REPOSITORY": "o/r", "PR_NUMBER": "9", "PR_AUTHOR": "labsbox[bot]", "PR_BODY": BODY}


class RequestFixReviewTest(unittest.TestCase):
    def test_picks_the_assignees_of_each_fixed_ci_issue(self):
        for body, author, want in (
            (BODY, "labsbox[bot]", ["alice", "bob"]),
            (BODY, "alice", ["bob"]),
            ("Fixes #5", "labsbox[bot]", []),
            (None, "labsbox[bot]", []),
        ):
            self.assertEqual(r.reviewers("o/r", body, author, FakeGitHub(issues=ISSUES)), want, (body, author))

    def test_requests_the_review_or_mentions_the_reviewers_when_github_refuses(self):
        gh = FakeGitHub(issues=ISSUES)
        self.assertEqual(r.main(ENV, gh), 0)
        self.assertEqual((gh.reviewers, gh.issues[9]["comments"]), ({9: ["alice", "bob"]}, []))

        # A refused request mentions them once, however many events follow.
        gh = FakeGitHub(issues=ISSUES, fail=lambda args: "repos/o/r/pulls/9/requested_reviewers" in args)
        for _ in range(2):
            self.assertEqual(r.main(ENV, gh), 0)
        self.assertEqual(gh.reviewers, {})
        self.assertEqual(len(gh.issues[9]["comments"]), 1)
        self.assertTrue(gh.issues[9]["comments"][0].startswith("@alice @bob"))


if __name__ == "__main__":
    unittest.main()
