#!/usr/bin/env bash
# Runs one test command with no real infrastructure to start: `anvil`, `aztec` (a local network) and `docker` on its
# PATH are stubs that fail and say why. Tests run on in-process stand-ins (the light node, the L1 sim, the E2E world);
# a real network belongs to an isolated ci-full command (ISOLATE=1), which runs without this wrapper. See
# docs/conventions/test-all.md#goals. scripts/test-cmds.sh wraps every other test command in it.
#
# The one exception: the Postgres suites, which set TEST_REAL_POSTGRES=1, may run docker for their database.
set -euo pipefail
PATH="$(cd "$(dirname "$0")" && pwd)/stand-ins-only:$PATH"
export PATH
exec "$@"
