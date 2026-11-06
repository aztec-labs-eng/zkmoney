"""Tests for process_flake_log.py, against a fake GitHub. Run: scripts/run_test.sh flake-log"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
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


class ProcessFlakeLogTest(unittest.TestCase):
    def run_main(self, gh, text=FLAKES, env=MAIN, ci=True):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write(text)
        self.addCleanup(os.remove, f.name)
        return p.main([f.name, *(["--post-comment"] if ci else [])], env=env, gh=gh)

    def test_parses_the_lines_ci3_writes(self):
        self.assertEqual(
            p.parse_flakes(FLAKES),
            [{"cmd": SDK, "log": "http://ci.aztec-labs.com/abc123"}, {"cmd": CORE, "log": None}, {"cmd": CORE, "log": None}],
        )

    def test_hands_each_flaked_command_once_to_file_flakes(self):
        gh = FakeGitHub()
        self.assertEqual(self.run_main(gh), 0)
        [(workflow, inputs)] = gh.dispatched
        self.assertEqual(workflow, "file-flakes.yml")
        self.assertEqual(json.loads(inputs["flakes"]), [{"cmd": SDK, "log": "http://ci.aztec-labs.com/abc123"}, {"cmd": CORE, "log": None}])
        self.assertEqual((inputs["commit"], inputs["run_id"]), ("abc", "7"))

    def test_splits_flakes_that_overflow_one_dispatch_input_across_several(self):
        many = "".join(f"FLAKED: scripts/run_test.sh packages/sdk test/{n:04}.test.ts{'x' * 500} (1s) (code: 1)\n" for n in range(200))
        gh = FakeGitHub()
        self.run_main(gh, many)
        batches = [inputs["flakes"] for _, inputs in gh.dispatched]
        self.assertGreater(len(batches), 1)
        self.assertTrue(all(len(batch) <= p.INPUT_LIMIT for batch in batches))
        handed = [flake["cmd"] for batch in batches for flake in json.loads(batch)]
        self.assertEqual(handed, [flake["cmd"] for flake in p.parse_flakes(many)])

    def test_hands_off_nothing_outside_a_main_ci_run(self):
        for env, ci in ((dict(MAIN, REF_NAME="feature"), True), (MAIN, False)):
            gh = FakeGitHub()
            self.run_main(gh, env=env, ci=ci)
            self.assertEqual(gh.dispatched, [])

    def test_a_github_failure_does_not_fail_the_build(self):
        def missing(*args):
            raise FileNotFoundError("gh")

        for gh in (FakeGitHub(fail=True), missing):
            self.assertEqual(self.run_main(gh), 0)


if __name__ == "__main__":
    unittest.main()
