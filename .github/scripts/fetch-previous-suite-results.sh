#!/usr/bin/env bash
# Download the web E2E suite results of a branch's newest earlier pull_request CI run that left
# any (docs/ci-test-tiers.md#selection-guards) into <dir>. Exits 1 when none of the last five
# runs did. Needs GH_TOKEN with `actions: read`.
#
# Usage: fetch-previous-suite-results.sh <head branch> <current run id> <dir>
set -euo pipefail
branch=$1
current=$2
dir=$3
mkdir -p "$dir"
runs=$(gh api -X GET "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs" \
  -f branch="$branch" -f event=pull_request -f per_page=6 \
  --jq ".workflow_runs[] | select(.id != $current) | .id" | head -5)
for run in $runs; do
  urls=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?per_page=100" \
    --jq '.artifacts[] | select((.name | startswith("e2e-suite-results-")) and (.expired | not)) | .archive_download_url')
  [ -n "$urls" ] || continue
  i=0
  for url in $urls; do
    gh api "$url" > "$dir/$i.zip"
    unzip -o -q "$dir/$i.zip" -d "$dir/$i"
    rm "$dir/$i.zip"
    i=$((i + 1))
  done
  echo "Read suite results from run $run"
  exit 0
done
exit 1
