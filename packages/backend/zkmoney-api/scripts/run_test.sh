#!/usr/bin/env bash
# One of this package's tests, from anywhere, as CI3 runs it (scripts/test-cmds.sh at the repository root lists them):
#   scripts/run_test.sh <test file> [vitest args]    a test file, under the package's vitest
#   scripts/run_test.sh <package script> [args]     a package.json script, e.g. typecheck
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(git rev-parse --show-toplevel)
source "$root/scripts/stand-ins-only.sh"
# The Postgres suites' throwaway database: a container and a port of this run's own.
db_env() {
  # The one suite family allowed docker under scripts/stand-ins-only.sh, for its Postgres.
  export TEST_REAL_POSTGRES=1
  export ZKMONEY_API_TEST_DB_CONTAINER=${ZKMONEY_API_TEST_DB_CONTAINER:-zkmoney-api-test-$$}
  export ZKMONEY_API_TEST_DB_PORT=${ZKMONEY_API_TEST_DB_PORT:-$(python3 -c \
    'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')}
}
case "$1" in
  test:pg) db_env && exec pnpm run "$@" ;;
  *.test.* | *.spec.*) exec "$root/scripts/run_vitest.sh" "$@" ;;
  *) exec pnpm run "$@" ;;
esac
