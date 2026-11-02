#!/usr/bin/env bash
# One of this package's tests, from anywhere, as CI3 runs it (scripts/test-cmds.sh at the repository root lists them):
#   scripts/run_test.sh <test file> [vitest args]    a test file, under the package's vitest
#   scripts/run_test.sh <package script> [args]     a package.json script, e.g. typecheck
#   An L1 test (*.l1.test.ts) runs on its own L1 sim, and a sandbox E2E suite (test/e2e/*.e2e.ts) on its own light
#   node and L1, with 120s for each test and hook.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(git rev-parse --show-toplevel)
case "$1" in
  *.l1.test.ts)
    TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-120000} exec "$root/scripts/run_vitest.sh" -c vitest.l1.config.ts "$@"
    ;;
  test/e2e/*.e2e.ts)
    TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-120000} exec "$root/scripts/run_vitest.sh" -c vitest.e2e.light.config.ts "$@"
    ;;
  *.test.* | *.spec.*) exec "$root/scripts/run_vitest.sh" "$@" ;;
  *) exec pnpm run "$@" ;;
esac
