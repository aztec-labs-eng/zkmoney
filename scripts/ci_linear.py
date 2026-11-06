"""The issue tracker side of the CI scripts: one open Linear issue in ZKM per test command.

Each issue's description ends with the command's key (marker()), so a flake and a failure of the same
command find the same issue, labeled or not. Every call goes through query(), the one place that
knows the tracker, so a test passes a fake in its place.
"""
import hashlib
import json
import urllib.request

API = "https://api.linear.app/graphql"
TEAM_ID = "d5aa34a6-5eab-4ba1-ab99-c1c2165a1d35"  # ZKM
WANTED = "deflake-wanted"
OPEN = {"state": {"type": {"nin": ["completed", "canceled", "duplicate"]}}, "team": {"id": {"eq": TEAM_ID}}}


def marker(cmd):
    return f"ci-test:{hashlib.sha256(cmd.encode()).hexdigest()[:16]}"


def linear(env):
    """A query function for the Linear API key in env."""

    def query(text, variables):
        request = urllib.request.Request(
            API, data=json.dumps({"query": text, "variables": variables}).encode(),
            headers={"Authorization": env["LINEAR_API_KEY"], "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=20) as response:
            reply = json.load(response)
        if reply.get("errors"):
            raise ValueError(f"linear: {reply['errors'][0].get('message')}")
        return reply["data"]

    return query


def find(cmd, query):
    """The command's open issue, or None."""
    data = query("query($f: IssueFilter) { issues(filter: $f, first: 1) { nodes { id identifier url } } }",
                 {"f": {**OPEN, "description": {"contains": marker(cmd)}}})
    return next(iter(data["issues"]["nodes"]), None)


def deflake_pending(query):
    """Whether an open issue still waits for a LabsBox deflake session."""
    data = query("query($f: IssueFilter) { issues(filter: $f, first: 1) { nodes { id } } }",
                 {"f": {**OPEN, "labels": {"name": {"eq": WANTED}}}})
    return bool(data["issues"]["nodes"])


def create(cmd, title, body, labels, query):
    """Opens the command's issue with whichever of the labels the team has."""
    data = query("query($f: IssueLabelFilter) { issueLabels(filter: $f) { nodes { id } } }",
                 {"f": {"team": {"id": {"eq": TEAM_ID}}, "name": {"in": list(labels)}}})
    issue = {"teamId": TEAM_ID, "title": title, "description": f"{body}\n\n`{marker(cmd)}`",
             "labelIds": [label["id"] for label in data["issueLabels"]["nodes"]]}
    data = query("mutation($i: IssueCreateInput!) { issueCreate(input: $i) { issue { id identifier url } } }",
                 {"i": issue})
    return data["issueCreate"]["issue"]


def comment(issue, body, query):
    query("mutation($i: CommentCreateInput!) { commentCreate(input: $i) { success } }",
          {"i": {"issueId": issue["id"], "body": body}})


def assign(issue, user, query):
    query("mutation($id: String!, $i: IssueUpdateInput!) { issueUpdate(id: $id, input: $i) { success } }",
          {"id": issue["id"], "i": {"assigneeId": user}})
