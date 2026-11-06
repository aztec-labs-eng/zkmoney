"""An in-memory GitHub behind the gh commands the CI scripts run, for their tests."""
import json
import re
import subprocess


class FakeGitHub:
    def __init__(self, statuses=(), started="2026-11-06T10:00:00Z", commit_authors=None, fail=None):
        self.statuses, self.started = list(statuses), started
        self.commit_authors = commit_authors or {}
        self.fail = fail  # a predicate on the args, or True for every command

    def __call__(self, *args):
        if self.fail is True or (self.fail and self.fail(args)):
            raise subprocess.CalledProcessError(1, "gh", stderr="HTTP 403")
        path = next(arg for arg in args[1:] if arg.startswith("repos/"))
        if re.fullmatch(r"repos/o/r/commits/\w+/status\?per_page=100", path):
            return json.dumps([{"statuses": self.statuses}])
        if m := re.fullmatch(r"repos/o/r/commits/(\w+)", path):
            return json.dumps({"author": {"login": self.commit_authors[m[1]]}})
        if re.fullmatch(r"repos/o/r/actions/runs/\d+", path):
            return json.dumps({"run_started_at": self.started})
        raise AssertionError(f"FakeGitHub has no {' '.join(args)}")
