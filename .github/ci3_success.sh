#!/usr/bin/env bash
# After a passing CI3 run: records the tree as passed in its mode, so .github/ci3.sh skips it next time.
set -euo pipefail

"$(git rev-parse --show-toplevel)/bootstrap.sh" init || exit 1
NO_CD=1 source $(git rev-parse --show-toplevel)/ci3/source

# CI_CACHE_NAME is set by ci3.sh, with the tree hash in it.
cache_name="${CI_CACHE_NAME:-}"
if [ -z "$cache_name" ]; then
  echo "CI_CACHE_NAME not set, skipping cache upload"
  exit 0
fi
echo "https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}" > .ci-success.txt
echo "Saved CI success marker: $(cat .ci-success.txt)"
cache_upload "$cache_name" .ci-success.txt 2>&1 | grep -v "^$" || true
