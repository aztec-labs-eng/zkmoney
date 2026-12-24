#!/usr/bin/env bash
# One of this package's tests, from anywhere, as CI3 runs it (scripts/test-cmds.sh at the repository root lists them):
#   scripts/run_test.sh <suite file>.light.test.ts [vitest args]   a suite on the light node (ci-full only, --kind
#   app): an in-process Aztec node and L1 sim, with no anvil, so the stand-ins stay.
#   scripts/run_test.sh <suite file> [vitest args]   a suite on an L1 sim of its own, with no rollup (ci-full only,
#   --kind app). It runs apart from the stand-ins, with the Aztec toolchain on PATH, in a container of its own (CI3's
#   ISOLATE=1) with only loopback.
#   scripts/run_test.sh src/resolver_service.test.ts   the resolver gateway's suite, whose rate limiter is fleet-wide:
#   without OXIDE_TEST_REDIS_URL it runs beside a disposable Valkey (scripts/valkey-suite.sh), with the same toolchain.
#   scripts/run_test.sh src/inter_rollup.migration.ts [vitest args]   the inter-rollup migration suite (--kind app). It
#   starts its own anvil and Aztec node, on the toolchain's anvil. Its pinned older source comes from the copy of the
#   private release that v5-deps fetched, and its current-code source stages from this checkout, which fetches the
#   toolchain's solc and the Barretenberg reference strings when they are not cached.
#   scripts/run_test.sh <package script> [args]     a package.json script, e.g. typecheck
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(git rev-parse --show-toplevel)
source "$root/scripts/stand-ins-only.sh"
case "$1" in
  *.light.test.ts)
    TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-300000} exec "$root/scripts/run_vitest.sh" -c vitest.light.config.ts "$@"
    ;;
  *.test.ts | *.migration.ts)
    if [ "$1" = src/resolver_service.test.ts ] && [ -z "${OXIDE_TEST_REDIS_URL:-}" ]; then
      exec "$root/scripts/valkey-suite.sh" packages/app-e2e "$@"
    fi
    drop_stand_ins
    version=$(grep -m 1 '"update-versions":' "$root/package.json" | grep -o -- "--newVersion [0-9a-zA-Z.-]*" |
      awk '{print $2}' | sed 's/^v//')
    export PATH=$HOME/.aztec/versions/$version/internal-bin:$PATH
    case "$1" in
      *.migration.ts)
        export OXIDE_MIGRATION_ARTIFACT_BASE_URL=${OXIDE_MIGRATION_ARTIFACT_BASE_URL:-file://$root/.test-all/v5-runner/}
        TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-2400000} exec "$root/scripts/run_vitest.sh" -c vitest.migration.config.ts "$@"
        ;;
    esac
    TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-300000} exec "$root/scripts/run_vitest.sh" "$@"
    ;;
  *) exec pnpm run "$@" ;;
esac
