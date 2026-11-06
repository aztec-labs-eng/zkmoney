"""Tests for process_flake_log.py, against a fake GitHub and Slack. Run: scripts/run_test.sh flake-log"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_owners  # noqa: E402
import process_flake_log as p  # noqa: E402
from fake_github import FakeGitHub  # noqa: E402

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


def github(**kw):
    """The SDK test file was last changed by alice; commit abc is bob's."""
    return FakeGitHub(commit_authors={"abc": "bob"}, file_authors={"packages/sdk/test/a.test.ts": "alice"}, **kw)


class SlackCase(unittest.TestCase):
    """Records Slack posts instead of sending them; alice has a Slack id, bob has none."""

    def setUp(self):
        self.posts = []
        patches = {"post_slack": lambda text, env: self.posts.append(text), "slack_ids": lambda: {"alice": "UALICE"}}
        for name, fake in patches.items():
            real = getattr(ci_owners, name)
            setattr(ci_owners, name, fake)
            self.addCleanup(setattr, ci_owners, name, real)


class ProcessFlakeLogTest(SlackCase):
    def run_main(self, gh, env=MAIN, ci=True):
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
            gh = github()
            self.run_main(gh, env, ci)
            self.assertEqual((gh.issues, gh.dispatched, self.posts), ({}, [], []))

    def test_files_each_new_flake_once_assigns_its_suspect_and_requests_one_deflake(self):
        gh = github()
        self.run_main(gh)
        issues = gh.opened(p.LABEL)
        self.assertEqual([i["body"].splitlines()[0] for i in issues], [ci_owners.marker(SDK), ci_owners.marker(CORE)])
        self.assertEqual([sorted(i["labels"]) for i in issues], [["claudebox", "deflake-wanted", "flaky-test"]] * 2)
        # The typecheck has no test file, so it goes to the commit's author.
        self.assertEqual([i["assignees"] for i in issues], [["alice"], ["bob"]])
        self.assertTrue(self.posts[0].startswith("<@UALICE>"))
        self.assertNotIn("<@", self.posts[1])
        self.assertEqual(gh.dispatched, ["flake-deflake.yml"])

    def test_a_flake_of_a_test_with_an_open_issue_of_either_kind_only_comments_on_it(self):
        gh = github(issues=[{"number": 3, "body": ci_owners.marker(SDK), "labels": [p.LABEL]},
                            {"number": 4, "body": ci_owners.marker(CORE), "labels": ["test-failure"]}])
        self.run_main(gh)
        self.assertEqual([len(i["comments"]) for i in gh.issues.values()], [1, 1])
        self.assertEqual((len(gh.issues), gh.dispatched, self.posts), (2, [], []))

    def test_retries_the_deflake_while_an_issue_still_waits_for_one(self):
        gh = github(issues=[{"number": 3, "body": ci_owners.marker(SDK), "labels": [p.LABEL, p.WANTED]},
                            {"number": 4, "body": ci_owners.marker(CORE), "labels": [p.LABEL]}])
        self.run_main(gh)
        self.assertEqual(gh.dispatched, ["flake-deflake.yml"])

    def test_a_refused_assignment_still_files_the_issue_and_requests_the_deflake(self):
        gh = github(fail=lambda args: args[-1].startswith("assignees[]="))
        self.assertEqual(self.run_main(gh), 0)
        self.assertEqual((len(gh.opened(p.LABEL)), gh.dispatched), (2, ["flake-deflake.yml"]))

    def test_a_github_failure_does_not_fail_the_build(self):
        def missing(*args):
            raise FileNotFoundError("gh")

        for gh in (github(fail=True), missing):
            self.assertEqual(self.run_main(gh), 0)


if __name__ == "__main__":
    unittest.main()
