#!/usr/bin/env bash
# One of this package's tests, from anywhere, as CI3 runs it (scripts/test-cmds.sh at the repository root lists them):
#   scripts/run_test.sh <*.anvil.test.ts> [vitest args]   a suite that starts its own anvil (--kind app, ci-full only). It
#   runs apart from the stand-ins, on the Aztec toolchain's anvil, in a container of its own (CI3's ISOLATE=1).
#   scripts/run_test.sh <test file> [vitest args]         a canonical test file
#   scripts/run_test.sh <package script> [args]           a package.json script, e.g. typecheck
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(git rev-parse --show-toplevel)
source "$root/scripts/stand-ins-only.sh"
case "$1" in
  *.anvil.test.ts)
    drop_stand_ins
    version=$(grep -m 1 '"update-versions":' "$root/package.json" | grep -o -- "--newVersion [0-9a-zA-Z.-]*" |
      awk '{print $2}' | sed 's/^v//')
    export PATH=$HOME/.aztec/versions/$version/internal-bin:$PATH
    TEST_TIMEOUT_MS=${TEST_TIMEOUT_MS:-120000} exec "$root/scripts/run_vitest.sh" -c vitest.anvil.config.ts "$@"
    ;;
  *.test.*) exec "$root/scripts/run_vitest.sh" "$@" ;;
  *) exec pnpm run "$@" ;;
esac
