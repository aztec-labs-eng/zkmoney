#!/usr/bin/env bash
# One of this package's tests, from anywhere, as CI3 runs it (scripts/test-cmds.sh at the repository root lists them):
#   scripts/run_test.sh <test file> [vitest args]    a test file, under the package's vitest
#   scripts/run_test.sh <package script> [args]     a package.json script, e.g. typecheck
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(git rev-parse --show-toplevel)
source "$root/scripts/stand-ins-only.sh"
case "$1" in
  # The Postgres suite, beside a disposable Postgres that a CI3 compose project serves.
  test:pg) exec "$root/scripts/postgres-suite.sh" packages/backend/zkmoney-api test:pg zkmoney_api_test ;;
  # The reader provisioner's suites, with psql and a server of their own (ci-full, in an isolated container).
  test:provisioner) exec scripts/provisioner-suite.sh ;;
  *.test.* | *.spec.*) exec "$root/scripts/run_vitest.sh" "$@" ;;
  *) exec pnpm run "$@" ;;
esac
