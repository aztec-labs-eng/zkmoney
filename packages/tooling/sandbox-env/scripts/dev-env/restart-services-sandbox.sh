#!/usr/bin/env bash
# Restarts the running account-service and resolver-service detached, so they boot into the deployment
# a portal roll moved the sandbox to: account-service from the served profile, resolver-service from its
# .env.sandbox. A service that is not running stays down.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

PORT_OFFSET="${PORT_OFFSET:-0}"
export ACCOUNT_PORT=$((5060 + PORT_OFFSET)) CONFIG_PORT=8083
RESOLVER_PORT=$((5070 + PORT_OFFSET))
LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/webwallet-sandbox-logs}"
mkdir -p "$LOG_DIR"

restart() {
  local name="$1" port="$2" start="$3"
  if ! port_in_use "$port"; then
    say "$name is not running; left down"
    return
  fi
  kill_port "$port" "$name"
  "${DETACH[@]}" bash -c ". '$HERE/lib.sh'; $start" >"$LOG_DIR/$name.log" 2>&1 </dev/null &
  if ! wait_http "http://localhost:$port/health" 120; then
    echo "$name did not come back on :$port (see $LOG_DIR/$name.log)" >&2
    exit 1
  fi
  say "$name restarted (log $LOG_DIR/$name.log)"
}

restart account-service "$ACCOUNT_PORT" start_account_service
restart resolver-service "$RESOLVER_PORT" start_resolver_service
