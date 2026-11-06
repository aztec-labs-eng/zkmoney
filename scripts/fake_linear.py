"""An in-memory Linear team behind ci_linear's queries, for the CI scripts' tests."""


class FakeLinear:
    def __init__(self, issues=(), labels=("test-failure",), fail=None):
        self.issues = []
        self._add(issues)
        self.labels = list(labels)
        self.fail = fail  # a predicate on the query text, or True for every query

    def _add(self, issues):
        for issue in issues:
            n = len(self.issues)
            issue = {"state": "started", "labels": [], "assignee": None, "comments": [], **issue}
            self.issues.append(issue)
            issue.setdefault("id", f"id-{n}")
            issue.setdefault("identifier", f"ZKM-{100 + n}")
            issue.setdefault("url", f"https://linear.app/aztec-labs/issue/ZKM-{100 + n}")

    def __call__(self, text, variables):
        if self.fail is True or (self.fail and self.fail(text)):
            raise ValueError("linear: forbidden")
        if "issueLabels(" in text:
            names = variables["f"]["name"]["in"]
            return {"issueLabels": {"nodes": [{"id": n} for n in self.labels if n in names]}}
        if "issueCreate(" in text:
            given = variables["i"]
            number = len(self.issues) + 1
            issue = {"id": f"id-{number}", "identifier": f"ZKM-{number}", "url": f"https://linear.app/aztec-labs/issue/ZKM-{number}",
                     "title": given["title"], "description": given["description"], "labels": given["labelIds"],
                     "state": "backlog", "assignee": None, "comments": []}
            self.issues.append(issue)
            return {"issueCreate": {"issue": issue}}
        if "commentCreate(" in text:
            self._by_id(variables["i"]["issueId"])["comments"].append(variables["i"]["body"])
            return {"commentCreate": {"success": True}}
        if "issueUpdate(" in text:
            self._by_id(variables["id"])["assignee"] = variables["i"]["assigneeId"]
            return {"issueUpdate": {"success": True}}
        if "issues(" in text:
            f = variables["f"]
            found = [i for i in self.issues if i["state"] not in f["state"]["type"]["nin"]
                     and f["description"]["contains"] in i.get("description", "")]
            return {"issues": {"nodes": found}}
        raise AssertionError(f"FakeLinear has no query {text}")

    def _by_id(self, issue_id):
        return next(issue for issue in self.issues if issue["id"] == issue_id)

    def opened(self):
        """The issues the code under test opened."""
        return [issue for issue in self.issues if issue.get("title")]
