#!/usr/bin/env bash
# The PR's web wallet bench results against its base's, in the PR's description (docs/web-wallet/performance.md).
set -euo pipefail
: "${PR_NUMBER:?required}" "${PR_BASE_REF:?required}" "${GITHUB_SERVER_URL:?required}" "${GITHUB_REPOSITORY:?required}"

cd "$(git rev-parse --show-toplevel)"
./bootstrap.sh init || exit 1
NO_CD=1 source ci3/source_base

head=$(git rev-parse HEAD)
tree=$(git rev-parse HEAD^{tree})
dir=$(mktemp -d)
if cache_download "bench-$tree.tar.gz" "$dir"; then
  # bench_compare walks the base's first-parent history from the merge base.
  [ "$(git rev-parse --is-shallow-repository)" = true ] && unshallow=--unshallow || unshallow=
  git fetch --quiet --no-tags --filter=blob:none $unshallow origin \
    "+refs/heads/$PR_BASE_REF:refs/remotes/origin/$PR_BASE_REF"
  # The base may have no results yet; the report says so.
  ci3/bench_compare HEAD --baseline "origin/$PR_BASE_REF" --window 5 --out "$dir/compare.json" ||
    rm -f "$dir/compare.json"
else
  echo "perf-report: no bench results for tree $tree"
fi
node .github/scripts/perf-report.mjs "$dir" "$PR_NUMBER" "$head" \
  "https://build-cache.aztec-labs.com/bench-profile-$tree.tar.gz" \
  "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/$head/docs/web-wallet/performance.md#the-measures"
