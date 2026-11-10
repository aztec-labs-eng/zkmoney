#!/usr/bin/env bash
# The web wallet's perf samples as CI3 bench results in PERF_OUT (default bench-out/): docs/web-wallet/performance.md.
# Needs what scripts/e2e-light.sh needs (`make wallet-dist`).
#
#   PERF_RUNS=<n> scripts/perf.sh [playwright args]
set -euo pipefail
cd "$(dirname "$0")/.."
export PERF_OUT=${PERF_OUT:-$PWD/bench-out}
rm -rf "$PERF_OUT"
E2E_CONFIG=playwright.perf.config.ts scripts/e2e-light.sh --output="$PERF_OUT/test-results" --reporter=list "$@"
node perf/summarize.ts "$PERF_OUT"
