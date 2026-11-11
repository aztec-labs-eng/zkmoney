#!/usr/bin/env bash
# One of this package's tests, from anywhere, as CI3 runs it (scripts/test-cmds.sh at the repository root lists them):
#   scripts/run_test.sh <test file> [vitest args]    a test file, under the package's vitest
#   scripts/run_test.sh <package script> [args]     a package.json script, e.g. typecheck
#   A sandbox suite (*.sandbox.test.ts) runs in an E2E world of its own, restored from the world snapshot
#   (E2E_WORLD_SNAPSHOT, default .test-all/e2e-world, which the Makefile's e2e-world target builds), with 450s for
#   each test and hook: a move waits up to 300s on the world's relayer, and CI3 ends a command at 600s.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(git rev-parse --show-toplevel)
source "$root/scripts/stand-ins-only.sh"
case "$1" in
  *.sandbox.test.ts)
    export E2E_WORLD_SNAPSHOT=${E2E_WORLD_SNAPSHOT:-$root/.test-all/e2e-world}
    # The in-process services log through synchronous streams; at info that alone stalls a worker for seconds.
    [ -n "${TEST_LOGS:-}" ] || export LOG_LEVEL="${LOG_LEVEL:-warn}"
    TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-450000} exec "$root/scripts/run_vitest.sh" -c vitest.world.config.ts "$@"
    ;;
  *.test.* | *.spec.*) exec "$root/scripts/run_vitest.sh" "$@" ;;
  *) exec pnpm run "$@" ;;
esac
