#!/usr/bin/env python3
"""List or delete staging previews whose newest object is more than three days old."""

import argparse
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone


def aws(*args):
    result = subprocess.check_output(["aws", *args, "--output", "json", "--no-cli-pager"], text=True)
    return json.loads(result)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("app", choices=["wallet", "campaign"])
parser.add_argument("handle", nargs="?", help="Delete this preview after rechecking its age; omit to list candidates")
args = parser.parse_args()

handle_pattern = r"wallet-pr-([0-9]+)" if args.app == "wallet" else r"pr-([0-9]+)"
if args.handle and not re.fullmatch(handle_pattern, args.handle):
    parser.error("invalid preview handle")

fact = (
    "/obsidion/staging/facts/web-wallet/bucket"
    if args.app == "wallet"
    else "/launch-campaign/staging/facts/frontend/bucket"
)
bucket = aws("ssm", "get-parameter", "--name", fact)["Parameter"]["Value"]
if not bucket or bucket == "NONE":
    raise SystemExit(f"Preview bucket is not provisioned: {fact}")

prefix = f"previews/{args.handle}/" if args.handle else "previews/"
objects = aws("s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix).get("Contents", [])
newest = {}
for obj in objects:
    match = re.match(rf"^previews/({handle_pattern})/", obj["Key"])
    if not match:
        continue
    handle = match[1]
    modified = datetime.fromisoformat(obj["LastModified"].replace("Z", "+00:00"))
    newest[handle] = max(newest.get(handle, modified), modified)

cutoff = datetime.now(timezone.utc) - timedelta(days=3)
expired = sorted(handle for handle, modified in newest.items() if modified < cutoff)
if args.handle:
    if args.handle not in expired:
        print(f"Keeping {args.handle}: refreshed within three days or already absent")
    else:
        subprocess.run(["aws", "s3", "rm", "--recursive", f"s3://{bucket}/{prefix}", "--no-cli-pager"], check=True)
        print(f"Removed {args.handle}; last upload {newest[args.handle].isoformat()}")
else:
    previews = [{"handle": handle, "pr": re.fullmatch(handle_pattern, handle)[1]} for handle in expired]
    print(json.dumps(previews))
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            output.write(f"previews={json.dumps(previews)}\n")
