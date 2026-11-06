"""Tests for file_flakes.py, against a fake GitHub, Linear and Slack. Run: scripts/run_test.sh flake-log"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_linear  # noqa: E402
import ci_owners  # noqa: E402
import file_flakes as f  # noqa: E402
from fake_github import FakeGitHub  # noqa: E402
from fake_linear import FakeLinear  # noqa: E402

SDK = "scripts/run_test.sh packages/sdk test/a.test.ts"
CORE = "scripts/run_test.sh packages/core typecheck"
FLAKES = [{"cmd": SDK, "log": "http://ci.aztec-labs.com/abc123"}, {"cmd": CORE, "log": None}]
ENV = {"GITHUB_REPOSITORY": "o/r", "RUN_ID": "7", "COMMIT_HASH": "abc", "FLAKES": json.dumps(FLAKES)}


def github(**kw):
    """The SDK test file was last changed by alice; commit abc is bob's."""
    return FakeGitHub(commit_authors={"abc": "bob"}, file_authors={"packages/sdk/test/a.test.ts": "alice"}, **kw)


class SlackCase(unittest.TestCase):
    """Records Slack posts instead of sending them. alice is in the people map, bob is not."""

    def setUp(self):
        self.posts = []
        patches = {"post_slack": lambda text, env: self.posts.append(text),
                   "people": lambda: {"alice": {"slack": "UALICE", "linear": "lin-alice"}}}
        for name, fake in patches.items():
            real = getattr(ci_owners, name)
            setattr(ci_owners, name, fake)
            self.addCleanup(setattr, ci_owners, name, real)


class FileFlakesTest(SlackCase):
    def test_files_each_new_flake_assigns_its_suspect_and_requests_one_deflake(self):
        gh, linear = github(), FakeLinear()
        self.assertEqual(f.main(ENV, gh, linear), 0)
        issues = linear.opened()
        self.assertEqual([i["description"].endswith(f"`{ci_linear.marker(c)}`") for i, c in zip(issues, (SDK, CORE))], [True, True])
        self.assertEqual([i["labels"] for i in issues], [["flaky-test", "deflake-wanted"]] * 2)
        # The typecheck has no test file, so it goes to bob, the commit's author, who has no Linear user.
        self.assertEqual([i["assignee"] for i in issues], ["lin-alice", None])
        self.assertTrue(self.posts[0].startswith("<@UALICE>"))
        self.assertNotIn("<@", self.posts[1])
        self.assertEqual(gh.workflows(), ["flake-deflake.yml"])

    def test_a_flake_of_a_test_with_an_open_issue_of_either_kind_only_comments_on_it(self):
        linear = FakeLinear(issues=[{"description": ci_linear.marker(SDK), "labels": ["flaky-test"]},
                                    {"description": ci_linear.marker(CORE), "labels": ["test-failure"]}])
        gh = github()
        f.main(ENV, gh, linear)
        self.assertEqual([len(i["comments"]) for i in linear.issues], [1, 1])
        self.assertEqual((linear.opened(), gh.dispatched, self.posts), ([], [], []))

    def test_a_closed_or_duplicate_issue_does_not_count_as_the_commands_issue(self):
        linear = FakeLinear(issues=[{"description": ci_linear.marker(SDK), "state": "duplicate"},
                                    {"description": ci_linear.marker(CORE), "state": "completed"}])
        f.main(ENV, github(), linear)
        self.assertEqual(len(linear.opened()), 2)

    def test_a_filer_that_lost_a_race_keeps_the_older_issue_and_pings_no_one(self):
        # Another filer opens the SDK test's issue between this one's lookup and its create.
        linear = FakeLinear(raced=[{"description": ci_linear.marker(SDK), "labels": ["test-failure"]}])
        f.main(ENV, github(), linear)
        [raced] = [i for i in linear.issues if not i.get("title")]
        self.assertEqual(len(raced["comments"]), 1)
        self.assertEqual([i["title"] for i in linear.opened()], [f"Flaky test: {CORE}"])
        self.assertEqual(len(self.posts), 1)

    def test_retries_the_deflake_while_an_issue_still_waits_for_one(self):
        linear = FakeLinear(issues=[{"description": ci_linear.marker(SDK), "labels": ["flaky-test", "deflake-wanted"]},
                                    {"description": ci_linear.marker(CORE), "labels": ["flaky-test"]}])
        gh = github()
        f.main(ENV, gh, linear)
        self.assertEqual(gh.workflows(), ["flake-deflake.yml"])

    def test_files_without_the_labels_the_team_lacks(self):
        linear = FakeLinear(labels=())
        f.main(ENV, github(), linear)
        self.assertEqual([i["labels"] for i in linear.opened()], [[], []])

    def test_a_refused_assignment_still_files_the_issue_and_requests_the_deflake(self):
        gh, linear = github(), FakeLinear(fail=lambda text: "issueUpdate(" in text)
        self.assertEqual(f.main(ENV, gh, linear), 0)
        self.assertEqual((len(linear.opened()), gh.workflows()), (2, ["flake-deflake.yml"]))

    def test_a_linear_failure_does_not_fail_the_job(self):
        self.assertEqual(f.main(ENV, github(), FakeLinear(fail=True)), 0)


if __name__ == "__main__":
    unittest.main()
