"""Finds who to assign a test that flaked or failed on main, and pings them in Slack.

The suspect for a failure is the author of the commit it failed at. The suspect for a flake is
the last author of its test file, else the commit's author. .github/slack-ids.json maps GitHub
logins to Slack member ids; a suspect without one is named, not tagged.
"""
import json
import os
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHANNEL = "C0ADAFFC25S"  # #team-obsidion
# LabsBox sessions may comment on, relabel and close only issues with this label.
LABSBOX_LABEL = ("claudebox", "5319e7", "Created or managed by ClaudeBox")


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
        commits = json.loads(gh("api", f"repos/{repo}/commits?path={path}&per_page=1"))
        if commits and (name := login(commits[0])):
            return name
    return commit_author(repo, sha, gh)


def create_labels(repo, labels, gh):
    for name, color, *description in (*labels, LABSBOX_LABEL):
        gh("label", "create", name, "-R", repo, "--color", color, *(["--description", *description] if description else []), "--force")


def assign(repo, number, name, gh):
    gh("api", "-X", "POST", f"repos/{repo}/issues/{number}/assignees", "-f", f"assignees[]={name}")


def slack_ids():
    try:
        with open(os.path.join(ROOT, ".github", "slack-ids.json")) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def mention(name):
    if not name:
        return "No suspect found"
    slack = slack_ids().get(name)
    return f"<@{slack}>" if slack else f"{name} (no Slack id in .github/slack-ids.json)"


def post_slack(text, env):
    """Posts to #team-obsidion. Without SLACK_BOT_TOKEN it prints the message instead."""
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
