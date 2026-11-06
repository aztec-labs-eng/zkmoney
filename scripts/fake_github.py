"""An in-memory GitHub behind the gh commands the CI scripts run, for their tests.

Tests assert the state it ends in (issues, assignees, comments, dispatches, review requests), not
the commands it received.
"""
import json
import re
import subprocess


def _flag(args, name):
    return [args[i + 1] for i, arg in enumerate(args) if arg == name]


class FakeGitHub:
    def __init__(self, issues=(), statuses=(), started="2026-11-06T10:00:00Z", commit_authors=None,
                 file_authors=None, fail=None):
        self.issues = {issue["number"]: {"labels": [], "assignees": [], "comments": [], **issue} for issue in issues}
        self.statuses, self.started = list(statuses), started
        self.commit_authors, self.file_authors = commit_authors or {}, file_authors or {}
        self.fail = fail  # a predicate on the args, or True for every command
        self.dispatched, self.reviewers = [], {}

    def __call__(self, *args):
        if self.fail is True or (self.fail and self.fail(args)):
            raise subprocess.CalledProcessError(1, "gh", stderr="HTTP 403")
        if args[:2] == ("issue", "list"):
            label = _flag(args, "--label")[0]
            return json.dumps([self._json(i) for i in self.issues.values() if label in i["labels"]])
        if args[:2] == ("issue", "create"):
            number = max(self.issues, default=0) + 1
            self.issues[number] = {"number": number, "title": _flag(args, "--title")[0], "body": _flag(args, "--body")[0],
                                   "labels": _flag(args, "--label"), "assignees": [], "comments": []}
            return f"https://github.com/o/r/issues/{number}\n"
        if args[:2] == ("issue", "comment"):
            self.issues[int(args[2])]["comments"].append(_flag(args, "--body")[0])
            return ""
        if args[:2] in (("label", "create"),):
            return ""
        if args[:2] == ("workflow", "run"):
            self.dispatched.append(args[2])
            return ""
        return self._api(args)

    def _api(self, args):
        method = _flag(args, "-X")[0] if "-X" in args else "GET"
        path = next(arg for arg in args[1:] if arg.startswith("repos/"))
        fields = _flag(args, "-f")
        if m := re.fullmatch(r"repos/o/r/commits\?path=(.+?)(?:&sha=\w+)?&per_page=1", path):
            author = self.file_authors.get(m[1])
            return json.dumps([{"author": {"login": author}}] if author else [])
        if m := re.fullmatch(r"repos/o/r/commits/(\w+)/status\?per_page=100", path):
            return json.dumps([{"statuses": self.statuses}])
        if m := re.fullmatch(r"repos/o/r/commits/(\w+)", path):
            return json.dumps({"author": {"login": self.commit_authors[m[1]]}})
        if re.fullmatch(r"repos/o/r/actions/runs/\d+", path):
            return json.dumps({"run_started_at": self.started})
        if m := re.fullmatch(r"repos/o/r/issues/(\d+)/assignees", path):
            self.issues[int(m[1])]["assignees"] += [f.split("=", 1)[1] for f in fields]
            return "{}"
        if m := re.fullmatch(r"repos/o/r/issues/(\d+)/comments", path):
            self.issues[int(m[1])]["comments"].append(fields[0].split("=", 1)[1])
            return "{}"
        if m := re.fullmatch(r"repos/o/r/pulls/(\d+)/requested_reviewers", path):
            self.reviewers.setdefault(int(m[1]), []).extend(f.split("=", 1)[1] for f in fields)
            return "{}"
        if method == "GET" and (m := re.fullmatch(r"repos/o/r/issues/(\d+)", path)):
            return json.dumps(self._json(self.issues[int(m[1])]))
        raise AssertionError(f"FakeGitHub has no {method} {path}")

    def _json(self, issue):
        out = {**issue, "labels": [{"name": n} for n in issue["labels"]],
               "assignees": [{"login": n} for n in issue["assignees"]]}
        out.pop("comments")
        return out

    def opened(self, label):
        return [issue for issue in self.issues.values() if label in issue["labels"]]
