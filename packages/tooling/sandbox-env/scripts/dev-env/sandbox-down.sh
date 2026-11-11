#!/usr/bin/env bash
# Tear down the local sandbox stack brought up by sandbox-up.sh: the service launcher,
# backend services, oxide relayer, block ticker, aztec local network, anvil, and the wallet
# dev server when --wallet started it. Safe to run anytime — every step is a no-op when its
# target is already gone.
#
# Kills LISTENERS only (see kill_port in lib.sh): a plain port kill would also
# reap a browser tab connected to the aztec node / dev server.
#
# Default keeps per-sandbox state — bring-up detects a dead chain under a surviving
# manifest and redeploys, so a warm down→up is fast. Flag:
#   --wipe       also drop postgres volumes + all generated per-sandbox state
#                (oxide manifest, config profile, generated .env.sandbox files,
#                relayer sqlite, resolver data dirs, sdk test PXE stores, logs)
#                for a cold start.
set -uo pipefail # no -e: teardown keeps going when a target is already gone

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../../../.." && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/webwallet-sandbox-logs}"
AZTEC_LOG="${TMPDIR:-/tmp}/obsidion-aztec-sandbox.log"

WIPE=0
for arg in "$@"; do
  case "$arg" in
    --wipe) WIPE=1 ;;
    *) echo "Unknown flag: $arg (use --wipe)" >&2; exit 1 ;;
  esac
done

# Launcher first, so nothing respawns while services die under it.
pkill -f "start-servers-sandbox.sh" 2>/dev/null && say "stopped service launcher" || true

# The wallet dev server `sandbox-up --wallet` started, which leads its own process group. Only
# while a member of that group still runs `pnpm dev --strictPort`, starting or serving: the pid
# can be stale and reused, and a server started by hand keeps running.
if [ -f "$LOG_DIR/web-wallet.pid" ]; then
  WALLET_PID=$(cat "$LOG_DIR/web-wallet.pid")
  if ps -A -o pgid=,args= | awk -v g="$WALLET_PID" '$1 == g && /--strictPort/ { f = 1 } END { exit !f }'; then
    say "stopping web wallet dev server"
    kill -- -"$WALLET_PID" 2>/dev/null || true
  fi
  rm -f "$LOG_DIR/web-wallet.pid"
fi

# The second rollup stops before the source, whose process owns their shared anvil. Its command
# line puts --port first, so the local-network pattern below misses it.
for port in 8081 8881; do kill_port "$port" "second rollup"; done

# Pattern-killed processes without a stable listener port.
pkill -f "oxide-relayer.js"        2>/dev/null && say "stopped oxide relayer" || true
pkill -f "driveSandboxBlocks.ts"   2>/dev/null && say "stopped L2 block ticker" || true
pkill -f "start --local-network"   2>/dev/null && say "stopped aztec local network" || true
pkill -f "bb msgpack run"          2>/dev/null && say "stopped bb workers" || true

for port in "${SANDBOX_PORTS[@]}"; do kill_port "$port"; done

pkill -x anvil 2>/dev/null && say "stopped anvil" || true
# A second sweep for anything slow to release its port after the pattern kills.
sleep 1
for port in "${SANDBOX_PORTS[@]}"; do
  pids=$(listeners_on "$port")
  [ -n "$pids" ] && echo "$pids" | xargs kill -9 2>/dev/null || true
done
pkill -9 -f "bb msgpack run" 2>/dev/null || true

if [ "$WIPE" = "1" ]; then
  say "removing datastore containers + volumes"
  (cd "$BACKEND_DIR/account-service" && docker compose down -v 2>/dev/null) || true
  (cd "$BACKEND_DIR/zkmoney-api" && docker compose down -v 2>/dev/null) || true
  (cd "$SANDBOX_ENV_DIR/resolver-service" && docker compose down -v 2>/dev/null) || true
  say "removing per-sandbox state"
  # generated/ carries the profile + oxide manifest; the deployer's sandbox state carries the
  # deploy's envelope and resume state. Normal teardown preserves both (warm relaunches read them);
  # --wipe removes everything a fresh chain invalidates.
  rm -rf "$BACKEND_DIR/config-service/generated"
  rm -rf "$SANDBOX_DEPLOY_STATE"
  rm -f "$BACKEND_DIR/account-service/.env.sandbox"
  rm -f "$SANDBOX_ENV_DIR"/{oxide-relayer,resolver-service,mock-oxide-tee}/.env.sandbox
  rm -f "$SANDBOX_ENV_DIR/oxide-relayer/runtime/"oxide-relayer.*.sqlite3* 2>/dev/null
  rm -rf "$SANDBOX_ENV_DIR/resolver-service/data"/sandbox-resolver* 2>/dev/null
  # sdk test PXE stores key on the rollup address, which is DETERMINISTIC on
  # sandbox — a fresh chain reuses the dir and anchors on dead block hashes
  # ("Block hash not found ... possibly a reorg").
  rm -rf "$REPO_ROOT/packages/sdk"/pxe-0x*
  rm -f "$AZTEC_LOG"
  rm -rf "$LOG_DIR"
fi

echo ""
# Grace for the kernel to reap the killed listeners before a still-bound port counts
# as leftover. Kept well inside the shared E2E runner's cleanup timeout, which has to
# cover this wait on top of the kill sweeps above.
if leftover=$(wait_ports_clear "${SANDBOX_PORT_RELEASE_TIMEOUT:-10}" "${SANDBOX_PORTS[@]}"); then
  say "sandbox torn down — all ports clear"
else
  say "WARNING: still listening:$leftover"
  exit 1
fi
