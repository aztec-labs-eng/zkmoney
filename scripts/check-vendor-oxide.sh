#!/usr/bin/env bash
# Phase 0 sanity-check (oxide-integration.md §0.1.4): the vendored
# asserted_token_contract compiles standalone, without being linked into
# anything obsidion-side yet.
#
# Run by hand or from CI bootstrap. Skips gracefully if aztec-nargo isn't
# on PATH — local devs don't all have it installed.
set -euo pipefail

REPO_ROOT=$(git rev-parse --show-toplevel)
ATC_DIR="$REPO_ROOT/vendor/oxide/noir-projects/asserted_token_contract"

if [[ ! -d "$ATC_DIR" ]]; then
  echo "ERROR: $ATC_DIR not found — run \`git submodule update --init --recursive\`" >&2
  exit 1
fi

if ! command -v aztec-nargo >/dev/null 2>&1; then
  echo "SKIP: aztec-nargo not on PATH; vendor-oxide smoke compile skipped."
  exit 0
fi

cd "$ATC_DIR"
echo "Compiling vendored asserted_token_contract..."
aztec-nargo compile --silence-warnings
echo "vendor/oxide smoke compile OK."
