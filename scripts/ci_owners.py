"""Finds the suspect for a test that flaked or failed on main, and pings them in Slack."""
import json
import os
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHANNEL = "C0CFDNFTTEE"  # #obsidion-ci


def test_path(cmd):
    """The test file a ci3 command runs, or None: [VAR=value ...] scripts/run_test.sh <package> <file>[:line]."""
    words = cmd.split()
    while words and "=" in words[0]:
        words.pop(0)
    if len(words) < 3 or words[0] != "scripts/run_test.sh" or "/" not in words[1]:
        return None
    file = words[2].split(":")[0]
    return f"{words[1]}/{file}" if "." in os.path.basename(file) else None


def login(commit):
    author = (commit or {}).get("author") or {}
    name = author.get("login")
    return None if not name or name.endswith("[bot]") else name


def commit_author(repo, sha, gh):
    return login(json.loads(gh("api", f"repos/{repo}/commits/{sha}"))) if sha else None


def flake_suspect(repo, cmd, sha, gh):
    if path := test_path(cmd):
        at = f"&sha={sha}" if sha else ""  # the test file as the run tested it, not as main has it now
        commits = json.loads(gh("api", f"repos/{repo}/commits?path={path}{at}&per_page=1"))
        if commits and (name := login(commits[0])):
            return name
    return commit_author(repo, sha, gh)


def people():
    """GitHub login -> {"slack": member id, "linear": user id}, from .github/ci-people.json."""
    try:
        with open(os.path.join(ROOT, ".github", "ci-people.json")) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def linear_user(name):
    return people().get(name, {}).get("linear") if name else None


def mention(name):
    if not name:
        return "No suspect found"
    slack = people().get(name, {}).get("slack")
    return f"<@{slack}>" if slack else f"{name} (not in .github/ci-people.json)"


def post_slack(text, env):
    """Posts to #obsidion-ci. Without SLACK_BOT_TOKEN it prints the message instead."""
    token = env.get("SLACK_BOT_TOKEN")
    if not token:
        print(f"slack (no token): {text}")
        return
    request = urllib.request.Request(
        "https://slack.com/api/chat.postMessage",
        data=json.dumps({"channel": CHANNEL, "text": text}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json; charset=utf-8"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        reply = json.load(response)
    if not reply.get("ok"):
        raise ValueError(f"slack: {reply.get('error')}")
