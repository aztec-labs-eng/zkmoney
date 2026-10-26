#!/usr/bin/env bash
# Download a branch's newest E2E coverage map (docs/ci-test-tiers.md#coverage-map) into <dir>.
# Exits 1 when the branch has none. Needs GH_TOKEN with `actions: read`.
#
# Usage: fetch-coverage-map.sh <branch> <dir>
set -euo pipefail
branch=$1
dir=$2
name="e2e-coverage-map-${branch//\//-}"
url=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$name&per_page=20" \
  --jq '[.artifacts[] | select(.expired | not)][0].archive_download_url // empty')
[ -n "$url" ] || exit 1
mkdir -p "$dir"
gh api "$url" > "$dir/map.zip"
unzip -o -q "$dir/map.zip" -d "$dir"
