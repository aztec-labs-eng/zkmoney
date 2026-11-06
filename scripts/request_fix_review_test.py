"""Tests for request_fix_review.py, against a fake gh. Run: scripts/run_test.sh flake-log"""
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import request_fix_review as r  # noqa: E402

# #3 is a flake assigned to alice, #4 a failure assigned to bob and alice, #5 an unrelated issue
# assigned to carol, and #6 a PR.
ISSUES = {
    "3": {"labels": [{"name": "flaky-test"}], "assignees": [{"login": "alice"}]},
    "4": {"labels": [{"name": "test-failure"}], "assignees": [{"login": "bob"}, {"login": "alice"}]},
    "5": {"labels": [{"name": "bug"}], "assignees": [{"login": "carol"}]},
    "6": {"labels": [{"name": "flaky-test"}], "assignees": [{"login": "dave"}], "pull_request": {}},
}
ENV = {"GITHUB_REPOSITORY": "o/r", "PR_NUMBER": "9", "PR_AUTHOR": "labsbox[bot]",
       "PR_BODY": "Fixes #3, and closes #4.\n\nAlso fixes #5 and resolves #6. Fixes #3 again."}


class FakeGh:
    def __init__(self, refuse=False):
        self.refuse, self.calls = refuse, []

    def __call__(self, *args):
        self.calls.append(args)
        if args[0] == "api" and args[1].startswith("repos/o/r/issues/"):
            return json.dumps(ISSUES[args[1].rsplit("/", 1)[1]])
        if self.refuse and args[3].endswith("/requested_reviewers"):
            raise subprocess.CalledProcessError(1, "gh", stderr="HTTP 422")
        return "{}"

    def posts(self):
        return [call[3:] for call in self.calls if call[:3] == ("api", "-X", "POST")]


class RequestFixReviewTest(unittest.TestCase):
    def test_requests_the_assignees_of_each_fixed_ci_issue(self):
        gh = FakeGh()
        self.assertEqual(r.main(ENV, gh), 0)
        self.assertEqual(gh.posts(), [("repos/o/r/pulls/9/requested_reviewers",
                                       "-f", "reviewers[]=alice", "-f", "reviewers[]=bob")])

    def test_mentions_the_assignees_when_github_refuses_the_request(self):
        gh = FakeGh(refuse=True)
        self.assertEqual(r.main(ENV, gh), 0)
        comment = gh.posts()[-1]
        self.assertEqual(comment[0], "repos/o/r/issues/9/comments")
        self.assertTrue(comment[2].startswith("body=@alice @bob: "))

    def test_requests_nobody_without_a_fixed_ci_issue(self):
        gh = FakeGh()
        r.main(dict(ENV, PR_BODY="Fixes #5"), gh)
        self.assertEqual(gh.posts(), [])
        r.main(dict(ENV, PR_BODY=None), gh)
        self.assertEqual(gh.posts(), [])

    def test_leaves_out_the_pr_author(self):
        gh = FakeGh()
        r.main(dict(ENV, PR_AUTHOR="alice"), gh)
        self.assertEqual(gh.posts(), [("repos/o/r/pulls/9/requested_reviewers", "-f", "reviewers[]=bob")])


if __name__ == "__main__":
    unittest.main()
