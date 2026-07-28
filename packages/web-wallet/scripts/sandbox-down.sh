#!/usr/bin/env bash
# Tear down everything sandbox-up.sh started: service launcher, backend
# services, oxide relayer, aztec local network, anvil, and the postgres
# containers. Default keeps per-sandbox state (sandbox-up detects a dead chain
# under a surviving manifest and redeploys); --wipe also removes it for a fully
# cold next start:
#   - the oxide manifest (sandbox.json)
#   - the relayer's deployment-scoped sqlite (runtime copy itself is kept —
#     rebuilding it is the expensive part)
#   - the postgres volumes (claim ledger + email rows are chain-scoped; stale
#     rows eat signup quota against a fresh chain)
#   - the log directory
# Tracked files (deployed-contracts.json sandbox slots) are left to git.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/packages/backend"
LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/webwallet-sandbox-logs}"

WIPE=0
[ "${1:-}" = "--wipe" ] && WIPE=1

say() { echo ">>> $*"; }

kill_port() { # port, label
  local pids
  pids=$(lsof -ti:"$1" 2>/dev/null) || true
  if [ -n "$pids" ]; then
    say "stopping $2 (port $1)"
    echo "$pids" | xargs kill 2>/dev/null || true
    sleep 1
    pids=$(lsof -ti:"$1" 2>/dev/null) || true
    [ -n "$pids" ] && echo "$pids" | xargs kill -9 2>/dev/null || true
  fi
}

# The launcher first, so nothing respawns while services die under it.
pkill -f "start-servers-sandbox.sh" 2>/dev/null && say "stopped service launcher" || true

# Pattern-killed processes without a stable port.
pkill -f "oxide-relayer.js" 2>/dev/null && say "stopped oxide relayer" || true
pkill -f "driveSandboxBlocks.ts" 2>/dev/null && say "stopped L2 block ticker" || true

kill_port 8082 "address-registry"
kill_port 5010 "email-registry"
kill_port 5040 "fees"
kill_port 5060 "account-service"
kill_port 5070 "resolver-service"
kill_port 5071 "mock TEE enclave"
kill_port 5001 "enclave sidecar"

pkill -f "aztec start --local-network" 2>/dev/null && say "stopped aztec local network" || true
kill_port 8080 "aztec node (residual)"

pkill -x anvil 2>/dev/null && say "stopped anvil" || true
kill_port 8545 "anvil (residual)"

if [ "$WIPE" = "1" ]; then
  say "removing postgres containers + volumes"
  (cd "$BACKEND_DIR" && docker compose down -v 2>/dev/null) || true
  (cd "$BACKEND_DIR/email-registry" && docker compose down -v 2>/dev/null) || true
  say "removing per-sandbox state"
  rm -f "$BACKEND_DIR/address-registry/sandbox.json"
  rm -f "$BACKEND_DIR/oxide-relayer/runtime/"oxide-relayer.*.sqlite3
  # sdk test PXE stores are keyed by rollup address, which is DETERMINISTIC on
  # sandbox — a fresh chain reuses the dir and anchors on dead block hashes
  # ("Block hash not found ... possibly a reorg").
  rm -rf "$REPO_ROOT/packages/sdk"/pxe-0x*
  rm -rf "$LOG_DIR"
else
  say "stopping postgres containers (data kept; --wipe drops it)"
  (cd "$BACKEND_DIR" && docker compose stop 2>/dev/null) || true
  (cd "$BACKEND_DIR/email-registry" && docker compose stop 2>/dev/null) || true
fi

echo ""
say "residual listeners (should be empty)"
for port in 8545 8080 8082 5010 5040 5060 5070 5071 5001; do
  pids=$(lsof -ti:"$port" 2>/dev/null) || true
  [ -n "$pids" ] && printf "  %-5s STILL LISTENING (pid %s)\n" "$port" "$pids"
done
say "done"
