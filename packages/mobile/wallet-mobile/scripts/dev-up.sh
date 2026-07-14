#!/usr/bin/env bash
# Boot the local dev stack: backend servers, Metro, and the iOS app.
#
# Default: testnet network, real device. Each long-running process gets its own
# Terminal.app window via osascript so logs stay readable; the iOS build runs
# in the calling terminal.
#
# Use --help for flags and recipes.

set -euo pipefail

# ── Paths ────────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WALLET_MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$WALLET_MOBILE_DIR/../../.." && pwd)"

# ── Defaults ─────────────────────────────────────────────────────────────────
NETWORK="testnet"
TARGET="device"

usage() {
  cat <<'EOF'
Usage: scripts/dev-up.sh [--network sandbox|testnet] [--target device|simulator]

Boots backend servers, Metro, and the iOS app for local development. Each
long-running process opens in its own Terminal.app window so logs stay
readable; the iOS build runs in the calling terminal.

Flags:
  --network sandbox|testnet   L2 network. Sandbox also boots `aztec start --local-network`. Default: testnet.
  --target  device|simulator  iOS target. Default: device.
  -h, --help                  Show this help.

Recipes:
  scripts/dev-up.sh                                  # testnet + real device
  scripts/dev-up.sh --network sandbox                # sandbox + real device (also boots aztec)
  scripts/dev-up.sh --target simulator               # testnet + simulator
  scripts/dev-up.sh --network sandbox --target simulator
EOF
}

# ── Parse flags ──────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --network)   NETWORK="${2:-}"; shift 2 ;;
    --network=*) NETWORK="${1#*=}"; shift ;;
    --target)    TARGET="${2:-}"; shift 2 ;;
    --target=*)  TARGET="${1#*=}"; shift ;;
    -h|--help)   usage; exit 0 ;;
    *) echo "Unknown flag: $1" >&2; usage; exit 1 ;;
  esac
done

case "$NETWORK" in sandbox|testnet) ;; *) echo "--network must be sandbox or testnet (got: $NETWORK)" >&2; exit 1 ;; esac
case "$TARGET"  in device|simulator) ;; *) echo "--target must be device or simulator (got: $TARGET)" >&2; exit 1 ;; esac

# ── Helpers ──────────────────────────────────────────────────────────────────
c_blue=$'\033[1;34m'; c_green=$'\033[1;32m'; c_yellow=$'\033[1;33m'
c_red=$'\033[1;31m'; c_reset=$'\033[0m'

step() { printf '\n%s▶%s %s\n' "$c_green" "$c_reset" "$*"; }
log()  { printf '%s==>%s %s\n' "$c_blue" "$c_reset" "$*"; }
warn() { printf '%s[warn]%s %s\n' "$c_yellow" "$c_reset" "$*"; }
fail() { printf '%s[fail]%s %s\n' "$c_red" "$c_reset" "$*" >&2; exit 1; }

# Spawn a command in a new Terminal.app window. The tab title is set via the
# OSC 0 escape so windows are easy to identify visually. The wrapped command
# ends with `exec $SHELL` so the window stays open after the command exits —
# the user can read final state instead of watching the window vanish.
spawn_terminal() {
  local title="$1"; local cwd="$2"; local cmd="$3"
  local wrapped="printf '\\033]0;${title}\\007'; cd '${cwd}' && ${cmd}; echo; echo '[dev-up] window kept open — Cmd-W to close'; exec \$SHELL"
  # Escape for AppleScript string literal: backslash first, then double-quote.
  local escaped="${wrapped//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  osascript >/dev/null <<APPLESCRIPT
tell application "Terminal"
    activate
    do script "${escaped}"
end tell
APPLESCRIPT
}

# Return 0 if a TCP listener is bound to the given port on localhost.
# Used to skip re-spawning a Terminal window when the relevant process is
# already running from a previous `dev-up.sh` invocation.
port_in_use() {
  local port="$1"
  lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
}

# One-shot liveness check for the Aztec sandbox JSON-RPC. Returns 0 if it
# responds to node_getNodeInfo with `l1ContractAddresses`, 1 otherwise.
sandbox_is_up() {
  local body='{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
  local resp
  resp="$(curl -s -m 2 -X POST http://localhost:8080 \
            -H 'Content-Type: application/json' \
            -d "$body" 2>/dev/null || true)"
  [[ "$resp" == *l1ContractAddresses* ]]
}

# Poll the Aztec sandbox JSON-RPC until node_getNodeInfo returns a response
# containing l1ContractAddresses, or until timeout. Returns 0 on success, 1 on
# timeout. Prints a dot per attempt for liveness feedback.
wait_for_sandbox() {
  local timeout_secs="${1:-90}"
  local deadline=$(( $(date +%s) + timeout_secs ))
  while (( $(date +%s) < deadline )); do
    if sandbox_is_up; then
      return 0
    fi
    printf '.'
    sleep 2
  done
  return 1
}

# ── Pre-flight ───────────────────────────────────────────────────────────────
[[ -d "$WALLET_MOBILE_DIR/ios" && -f "$WALLET_MOBILE_DIR/package.json" ]] \
  || fail "Could not locate wallet-mobile (looked at $WALLET_MOBILE_DIR)."
command -v pnpm      >/dev/null || fail "pnpm not found in PATH"
command -v osascript >/dev/null || fail "osascript not found — this script requires macOS"
command -v curl      >/dev/null || fail "curl not found in PATH"
if [[ "$NETWORK" == "sandbox" ]]; then
  command -v aztec >/dev/null \
    || fail "aztec not found in PATH. Install the Aztec sandbox or run with --network testnet."
fi

SERVERS_SCRIPT="$WALLET_MOBILE_DIR/scripts/start-servers-${NETWORK}.sh"
[[ -x "$SERVERS_SCRIPT" ]] || fail "Expected $SERVERS_SCRIPT to exist and be executable."

SET_IP_SCRIPT="$WALLET_MOBILE_DIR/scripts/set-device-ip.sh"
[[ -x "$SET_IP_SCRIPT" ]] || fail "Expected $SET_IP_SCRIPT to exist and be executable."

# ── Plan summary ─────────────────────────────────────────────────────────────
step "Plan"
log  "Network:     $NETWORK"
log  "Target:      $TARGET"
log  "Wallet dir:  $WALLET_MOBILE_DIR"
if [[ "$NETWORK" == "sandbox" ]]; then
  log "Will spawn:  aztec sandbox → backend servers → Metro;  then run iOS build here"
else
  log "Will spawn:  backend servers → Metro;                   then run iOS build here"
fi

# ── 1. Refresh EXPO_PUBLIC_DEV_MACHINE_IP in .env ────────────────────────────
# Must happen before Metro starts and before `expo run:ios` reads .env, since
# both bake EXPO_PUBLIC_* values into their bundles at startup.
step "1  Setting device IP in .env"
"$SET_IP_SCRIPT"

# ── 2. (sandbox only) Boot aztec + wait for readiness ────────────────────────
# Skip the spawn if the sandbox is already responding on 8080 — the user has
# one running from a previous `dev-up.sh` invocation and we don't need a
# second Terminal window for the same process.
if [[ "$NETWORK" == "sandbox" ]]; then
  if sandbox_is_up; then
    step "2  Aztec sandbox already running on localhost:8080 — skipping spawn"
  else
    step "2  Starting Aztec sandbox in a new Terminal window"
    spawn_terminal "[obsidion] aztec sandbox" "$REPO_ROOT" "aztec start --local-network"

    log "Waiting for sandbox to respond on localhost:8080 (up to 90s)..."
    if wait_for_sandbox 90; then
      printf '\n'
      log "Sandbox is up."
    else
      printf '\n'
      fail "Sandbox did not become ready within 90s. Check the aztec window for errors."
    fi
  fi
fi

# ── 3. Backend servers ───────────────────────────────────────────────────────
# `start-servers-*.sh` boots address-registry first (port 8082) and every
# other service depends on it, so port 8082 is the canonical "backend stack
# is up" signal. Skip the spawn if it's already listening. For a clean
# restart the user can close the existing backend window manually.
if port_in_use 8082; then
  step "3  Backend servers already running (port 8082 in use) — skipping spawn"
else
  step "3  Starting backend servers in a new Terminal window ($NETWORK)"
  spawn_terminal "[obsidion] backend ($NETWORK)" "$WALLET_MOBILE_DIR" "$SERVERS_SCRIPT"
  log "Giving address-registry a moment to come up..."
  sleep 3
fi

# ── 4. Metro ─────────────────────────────────────────────────────────────────
# Metro binds 8081; if something's already there it's almost certainly a
# previous Metro instance. Skip the spawn so we don't stack two Metro
# windows that fight over the same port.
if port_in_use 8081; then
  step "4  Metro already running on localhost:8081 — skipping spawn"
else
  step "4  Starting Metro in a new Terminal window"
  spawn_terminal "[obsidion] metro" "$WALLET_MOBILE_DIR" "pnpm start --reset-cache"
  log "Giving Metro a moment to bind 8081..."
  sleep 3
fi

# ── 5. iOS build (this terminal) ─────────────────────────────────────────────
step "5  Building and launching the iOS app ($TARGET)"
log "From here on, this terminal is the iOS build log."
log "Backend servers, Metro$([[ "$NETWORK" == "sandbox" ]] && echo ", and the Aztec sandbox") are running in their own windows."
cd "$WALLET_MOBILE_DIR"
if [[ "$TARGET" == "device" ]]; then
  exec npx expo run:ios --device
else
  exec npx expo run:ios
fi
