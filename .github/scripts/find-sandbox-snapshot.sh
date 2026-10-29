#!/usr/bin/env bash
# Finds the sandbox snapshot for a key among this repo's Actions artifacts and downloads it.
#   find-sandbox-snapshot.sh <key> <dir>
# Prints one line for $GITHUB_ENV: SANDBOX_SNAPSHOT_RESTORE=<dir> after a complete download,
# otherwise SANDBOX_SNAPSHOT_SAVE=<dir>, so a miss deploys as before and saves a snapshot for later
# runs. Only snapshots saved in this repo on `next` or on this run's branch are trusted.
# Needs GH_TOKEN with actions: read.
set -uo pipefail
key=$1
dir=$2
branch=${GITHUB_HEAD_REF:-$GITHUB_REF_NAME}

fetch() {
  local id
  id=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=sandbox-snapshot-$key&per_page=100" \
    --jq "[.artifacts[] | select(.expired | not)
      | select(.workflow_run.head_repository_id == .workflow_run.repository_id)
      | select(.workflow_run.head_branch == \"next\" or .workflow_run.head_branch == \"$branch\")]
      | sort_by(.created_at) | last | .id // empty") || return 1
  [ -n "$id" ] || { echo "no sandbox snapshot for key $key" >&2; return 1; }
  rm -rf "$dir" "$dir.zip" && mkdir -p "$dir"
  gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" > "$dir.zip" &&
    unzip -q "$dir.zip" -d "$dir" &&
    [ -s "$dir/saved-at" ] && [ -s "$dir/node-info.json" ] &&
    zstd -tq "$dir/node.tar.zst" "$dir/files.tar.zst" && gzip -t "$dir/anvil-state.json.gz" || {
    echo "sandbox snapshot artifact $id is incomplete" >&2
    return 1
  }
  echo "restoring sandbox snapshot artifact $id (key $key)" >&2
}

if fetch; then
  echo "SANDBOX_SNAPSHOT_RESTORE=$dir"
else
  rm -rf "$dir"
  echo "SANDBOX_SNAPSHOT_SAVE=$dir"
fi
rm -f "$dir.zip"
