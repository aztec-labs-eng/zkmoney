#!/usr/bin/env bash
# One test file under the current package's own vitest, as CI3 runs it; each package's scripts/run_test.sh runs it
# from the package's directory. One worker. The module cache every process shares, so a file transforms once, not
# once per test file that imports it. No results cache: every process would rewrite its package's one file of test
# durations. TEST_TIMEOUT_MS (default 60000) times TIMEOUT_FACTOR (the ci-raise-timeout label) bounds each test and
# hook: vitest's defaults (5s, 10s) measure the host, not the code, when every core runs a test.
#
#   run_vitest.sh <test file> [vitest args]
set -euo pipefail
vitest=node_modules/.bin/vitest
[ -x "$vitest" ] || vitest="npx vitest"
timeout=$((${TEST_TIMEOUT_MS:-60000} * ${TIMEOUT_FACTOR:-1}))
exec $vitest run --maxWorkers=1 --experimental.fsModuleCache --no-cache \
  --testTimeout="$timeout" --hookTimeout="$timeout" "$@"
