#!/usr/bin/env python3
"""List or delete staging-hosted previews whose newest object is more than three days old.

A preview whose PR is open and labelled `preview-keep` is never deleted (the Google-registered
long-lived preview). Needs `gh` with GH_TOKEN / GH_REPO; an unreadable PR keeps the preview.
"""

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone

KEEP_LABEL = "preview-keep"


def aws(*args):
    result = subprocess.check_output(["aws", *args, "--output", "json", "--no-cli-pager"], text=True)
    return json.loads(result)


def kept(pr):
    """True when the PR is open and labelled preview-keep, or when that cannot be determined."""
    try:
        out = subprocess.check_output(
            ["gh", "pr", "view", pr, "--json", "state,labels", "--jq", "[.state, [.labels[].name]] | @json"],
            text=True,
            stderr=subprocess.PIPE,
        )
    except (subprocess.CalledProcessError, FileNotFoundError) as error:
        print(f"Keeping pr-{pr}: could not read its PR ({error})", file=sys.stderr)
        return True
    state, labels = json.loads(out)
    return state == "OPEN" and KEEP_LABEL in labels


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("app", choices=["wallet", "campaign"])
parser.add_argument("handle", nargs="?", help="Delete this preview after rechecking its age; omit to list candidates")
parser.add_argument(
    "--prod-backed",
    action="store_true",
    help="The prod-backed previews on staging's prod-preview host (facts web-wallet/prod-preview/*): wallet-pr-<n> under previews/, launch-pr-<n> under campaign/previews/",
)
args = parser.parse_args()

if args.app == "wallet":
    handle_pattern = r"wallet-pr-([0-9]+)"
elif args.prod_backed:
    handle_pattern = r"launch-pr-([0-9]+)"
else:
    handle_pattern = r"pr-([0-9]+)"
if args.handle and not re.fullmatch(handle_pattern, args.handle):
    parser.error("invalid preview handle")

if args.prod_backed:
    fact = "/obsidion/staging/facts/web-wallet/prod-preview/bucket"
elif args.app == "wallet":
    fact = "/obsidion/staging/facts/web-wallet/bucket"
else:
    fact = "/launch-campaign/staging/facts/frontend/bucket"
root = "campaign/previews/" if args.prod_backed and args.app == "campaign" else "previews/"
bucket = aws("ssm", "get-parameter", "--name", fact)["Parameter"]["Value"]
if not bucket or bucket == "NONE":
    raise SystemExit(f"Preview bucket is not provisioned: {fact}")

prefix = f"{root}{args.handle}/" if args.handle else root
objects = aws("s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix).get("Contents", [])
newest = {}
for obj in objects:
    match = re.match(rf"^{re.escape(root)}({handle_pattern})/", obj["Key"])
    if not match:
        continue
    handle = match[1]
    modified = datetime.fromisoformat(obj["LastModified"].replace("Z", "+00:00"))
    newest[handle] = max(newest.get(handle, modified), modified)

cutoff = datetime.now(timezone.utc) - timedelta(days=3)
expired = sorted(
    handle
    for handle, modified in newest.items()
    if modified < cutoff and not kept(re.fullmatch(handle_pattern, handle)[1])
)
if args.handle:
    if args.handle not in expired:
        print(f"Keeping {args.handle}: refreshed within three days, kept by its PR, or already absent")
    else:
        subprocess.run(["aws", "s3", "rm", "--recursive", f"s3://{bucket}/{prefix}", "--no-cli-pager"], check=True)
        print(f"Removed {args.handle}; last upload {newest[args.handle].isoformat()}")
else:
    previews = [{"handle": handle, "pr": re.fullmatch(handle_pattern, handle)[1]} for handle in expired]
    print(json.dumps(previews))
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write(f"previews={json.dumps(previews)}\n")
