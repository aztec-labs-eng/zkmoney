#!/usr/bin/env bash
# Main CI3 entry point (.github/workflows/ci3.yml). Skips a tree that already passed in this mode, else forwards to
# ci.sh. CI mode is passed as the first argument. Trimmed from aztec-node's.
set -euo pipefail

# AWS credentials come from the workflow's OIDC role, and the build instance's from its instance profile.
: "${GITHUB_TOKEN:?required}"

CI_MODE="${1:?CI_MODE must be provided as first argument}"
shift

"$(git rev-parse --show-toplevel)/bootstrap.sh" init || exit 1
NO_CD=1 source $(git rev-parse --show-toplevel)/ci3/source_base

function check_cache {
  echo_header "Cache Check"
  local tree_hash=$(git rev-parse HEAD^{tree})
  local cache_name="ci-success-${CI_MODE}-${tree_hash}.tar.gz"
  # For ci3_success.sh.
  echo "CI_CACHE_NAME=$cache_name" >> $GITHUB_ENV
  if [ "$CI_MODE" = bench ]; then
    # A tree's bench results stand for every commit with that tree; cache_upload keeps the first.
    if NO_CACHE=0 cache_exists "bench-$tree_hash.tar.gz"; then
      echo "Bench results for tree $tree_hash exist."
      exit 0
    fi
    echo "No bench results for tree $tree_hash, running the bench..."
  elif [[ " fast full " =~ " ${CI_MODE} " && "$GITHUB_RUN_ATTEMPT" -eq 1 ]]; then
    if cache_download "$cache_name" . 2>/dev/null && [ -f ".ci-success.txt" ]; then
      echo "Cache hit in .github/ci3.sh! Previous run: $(cat ".ci-success.txt")"
      exit 0
    fi
    echo "Cache miss in .github/ci3.sh, running CI in ${CI_MODE} mode..."
  else
    echo "Not using the .github/ci3.sh CI cache for mode $CI_MODE."
  fi
}

function main {
  echo_header "CI3 Main Script"
  echo "CI mode: $CI_MODE"
  if [ "${CI_MODE}" == "skip" ]; then
    echo "WARNING: CI is being skipped in this PR." >&2
    exit 0
  fi
  check_cache
  echo_header "Run ${CI_MODE} CI"
  exec ./ci.sh "${CI_MODE}" "$@"
}

main "$@"
