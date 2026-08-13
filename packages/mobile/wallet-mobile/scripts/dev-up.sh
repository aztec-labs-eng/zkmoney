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
TARGET_SET=0
SIMULATORS=1
SIMULATORS_SET=0
WITH_ENCLAVE=1
FORCE_DEPLOY=0

usage() {
  cat <<'EOF'
Usage: scripts/dev-up.sh [--network sandbox|testnet] [--target device|simulator]
                         [--simulators <n>] [--no-enclave] [--force-deploy]

Boots backend servers, Metro, and the iOS app for local development. Each
long-running process opens in its own Terminal.app window so logs stay
readable; the iOS build runs in the calling terminal.

Sandbox is full-parity and fully self-deploying: an --odyssey anvil (P-256
precompile, required by the account-service gasless path), the Aztec sandbox
attached to it, the oxide stack + Obsidion contract set (deployed on first
run or after a chain restart), the mock TEE/enclave, and the sandbox .env
profile (previous profile backed up to .env.bak).

Flags:
  --network sandbox|testnet   L2 network. Default: testnet.
  --target  device|simulator  iOS target. Default: device.
  --simulators <n>            Run on n simulators (n >= 2; implies --target simulator). Builds
                              once, installs the same bundle on every sim; all share the one
                              Metro. For multi-user testing (e.g. p2p transfers).
  --no-enclave                Sandbox only: skip the mock TEE/enclave (deposits still work;
                              withdrawals/TEE-signed sends don't).
  --force-deploy              Sandbox only: force oxide + Obsidion contract redeploy.
  -h, --help                  Show this help.

Recipes:
  scripts/dev-up.sh                                  # testnet + real device
  scripts/dev-up.sh --network sandbox                # full-parity sandbox + real device
  scripts/dev-up.sh --target simulator               # testnet + simulator
  scripts/dev-up.sh --network sandbox --target simulator
  scripts/dev-up.sh --network sandbox --simulators 2 # p2p testing: two users on two sims
EOF
}

# ── Parse flags ──────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --network)   NETWORK="${2:-}"; shift 2 ;;
    --network=*) NETWORK="${1#*=}"; shift ;;
    --target)    TARGET="${2:-}"; TARGET_SET=1; shift 2 ;;
    --target=*)  TARGET="${1#*=}"; TARGET_SET=1; shift ;;
    --simulators)   SIMULATORS="${2:-}"; SIMULATORS_SET=1; shift 2 ;;
    --simulators=*) SIMULATORS="${1#*=}"; SIMULATORS_SET=1; shift ;;
    --no-enclave)   WITH_ENCLAVE=0; shift ;;
    --force-deploy) FORCE_DEPLOY=1; shift ;;
    -h|--help)   usage; exit 0 ;;
    *) echo "Unknown flag: $1" >&2; usage; exit 1 ;;
  esac
done

case "$NETWORK" in sandbox|testnet) ;; *) echo "--network must be sandbox or testnet (got: $NETWORK)" >&2; exit 1 ;; esac
case "$TARGET"  in device|simulator) ;; *) echo "--target must be device or simulator (got: $TARGET)" >&2; exit 1 ;; esac
if [[ "$SIMULATORS_SET" == "1" ]]; then
  { [[ "$SIMULATORS" =~ ^[0-9]+$ ]] && (( SIMULATORS >= 2 )); } \
    || { echo "--simulators must be an integer >= 2 (got: $SIMULATORS); for a single sim use --target simulator" >&2; exit 1; }
  [[ "$TARGET_SET" == "1" && "$TARGET" == "device" ]] \
    && { echo "--simulators conflicts with --target device" >&2; exit 1; }
  TARGET="simulator"
fi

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

# Emit available iPhone simulators as "state|udid|name" lines: booted first, then shutdown models
# on the newest iOS runtime first. Multi-sim runs consume these top-down.
list_iphone_sims() {
  xcrun simctl list -j devices available | node -e '
    let s = "";
    process.stdin.on("data", d => (s += d)).on("end", () => {
      const { devices } = JSON.parse(s);
      const ver = rt => (rt.match(/iOS-(\d+)-(\d+)/) || [0, 0, 0]).slice(1).map(Number);
      const rows = Object.keys(devices)
        .filter(rt => rt.includes("iOS"))
        .sort((a, b) => { const [am, an] = ver(a), [bm, bn] = ver(b); return bm - am || bn - an; })
        .flatMap(rt => devices[rt])
        .filter(d => d.isAvailable && d.name.startsWith("iPhone"))
        .map(d => `${d.state}|${d.udid}|${d.name}`);
      rows.sort((a, b) => (b.startsWith("Booted") ? 1 : 0) - (a.startsWith("Booted") ? 1 : 0));
      process.stdout.write(rows.join("\n"));
    });'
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

# One-shot liveness check for the L1 JSON-RPC on localhost:8545.
anvil_is_up() {
  local resp
  resp="$(curl -s -m 2 -X POST http://localhost:8545 \
            -H 'Content-Type: application/json' \
            -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' 2>/dev/null || true)"
  [[ "$resp" == *result* ]]
}

wait_for_anvil() {
  local timeout_secs="${1:-30}"
  local deadline=$(( $(date +%s) + timeout_secs ))
  while (( $(date +%s) < deadline )); do
    if anvil_is_up; then
      return 0
    fi
    printf '.'
    sleep 1
  done
  return 1
}

metro_is_up() {
  curl -s -m 2 http://localhost:8081/status 2>/dev/null | grep -q "packager-status:running"
}

wait_for_metro() {
  local timeout_secs="${1:-300}"
  local deadline=$(( $(date +%s) + timeout_secs ))
  while (( $(date +%s) < deadline )); do
    if metro_is_up; then
      return 0
    fi
    printf '.'
    sleep 3
  done
  return 1
}

# Backend readiness = config-service serves the SELECTED network's profile
# document (a raw port check would adopt a listener serving the wrong
# directory — the sandbox and testnet launchers both bind 8083). On sandbox
# the profile is generated only after the launcher finishes any first-run
# deploys, and the oxide manifest route must answer too, so this doubles as
# the deploys-finished signal.
backend_ready() {
  if [[ "$NETWORK" == "sandbox" ]]; then
    curl -sf -m 2 http://localhost:8083/profiles/sandbox.json >/dev/null 2>&1 || return 1
    curl -sf -m 2 http://localhost:8083/oxide/sandbox.json >/dev/null 2>&1
  else
    curl -sf -m 2 http://localhost:8083/profiles/staging-v5.json >/dev/null 2>&1
  fi
}

wait_for_backend() {
  local timeout_secs="${1:-1800}"
  local deadline=$(( $(date +%s) + timeout_secs ))
  while (( $(date +%s) < deadline )); do
    if backend_ready; then
      return 0
    fi
    printf '.'
    sleep 5
  done
  return 1
}

# Replace (or append) a single KEY=value line in wallet-mobile/.env.
set_env_var() {
  local key="$1"; local val="$2"; local env_file="$WALLET_MOBILE_DIR/.env"
  if grep -q "^${key}=" "$env_file"; then
    sed -i '' "s|^${key}=.*|${key}=${val}|" "$env_file"
  else
    # Guard against a file with no trailing newline — appending would otherwise glue onto the last line.
    [[ -s "$env_file" && -n "$(tail -c 1 "$env_file")" ]] && printf '\n' >> "$env_file"
    printf '%s=%s\n' "$key" "$val" >> "$env_file"
  fi
}

# Point .env at the selected network's stack. EXPO_PUBLIC_* is baked into the JS
# bundle at build time, so this must run before Metro and the iOS build. A
# different-network profile is backed up to .env.bak first (repeated same-network
# runs don't clobber the backup). Sandbox-only values are reset when writing the
# testnet pair so a sandbox leftover can't leak into a testnet build.
apply_env_profile() {
  local env_file="$WALLET_MOBILE_DIR/.env"
  [[ -f "$env_file" ]] || fail "Expected $env_file to exist (copy .env.example first)."
  local current
  current="$(grep '^EXPO_PUBLIC_NETWORK=' "$env_file" | head -1 | cut -d= -f2 || true)"
  if [[ "$current" != "$NETWORK" ]]; then
    cp "$env_file" "$env_file.bak"
    log "Previous .env profile (EXPO_PUBLIC_NETWORK=${current:-unset}) backed up to .env.bak"
  fi
  set_env_var EXPO_PUBLIC_NETWORK "$NETWORK"
  if [[ "$NETWORK" == "sandbox" ]]; then
    set_env_var EXPO_PUBLIC_CONFIG_PROFILE_URL "http://localhost:8083/profiles/sandbox.json"
    set_env_var EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID sandbox
    set_env_var EXPO_PUBLIC_OXIDE_ENV local
    set_env_var EXPO_PUBLIC_OXIDE_MANIFEST_URL ""          # `local` dials config-service's manifest route
    set_env_var EXPO_PUBLIC_PAYLINK_STORAGE_URL ""
    set_env_var EXPO_PUBLIC_ACCOUNT_SERVICE_URL "http://localhost:5060"
    set_env_var EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE true
    set_env_var EXPO_PUBLIC_USE_SPONSOR_FPC true
    set_env_var EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE true
  else
    set_env_var EXPO_PUBLIC_CONFIG_PROFILE_URL "http://localhost:8083/profiles/staging-v5.json"
    set_env_var EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID staging-v5
    # Sandbox-only selectors off: staging/unset lets the profile's version supply the oxide pointer.
    set_env_var EXPO_PUBLIC_OXIDE_ENV ""
    set_env_var EXPO_PUBLIC_OXIDE_MANIFEST_URL ""
    set_env_var EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE false
  fi
  log "Applied $NETWORK profile to .env"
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
  command -v anvil >/dev/null \
    || fail "anvil not found in PATH. Install Foundry (the sandbox L1 needs anvil --odyssey)."
fi

# Sandbox launcher is shared across web + mobile (scripts/dev-env/); the testnet
# launcher stays mobile-local (no web equivalent).
if [[ "$NETWORK" == "sandbox" ]]; then
  SERVERS_SCRIPT="$REPO_ROOT/scripts/dev-env/start-servers-sandbox.sh"
else
  SERVERS_SCRIPT="$WALLET_MOBILE_DIR/scripts/start-servers-${NETWORK}.sh"
fi
[[ -x "$SERVERS_SCRIPT" ]] || fail "Expected $SERVERS_SCRIPT to exist and be executable."

SET_IP_SCRIPT="$WALLET_MOBILE_DIR/scripts/set-device-ip.sh"
[[ -x "$SET_IP_SCRIPT" ]] || fail "Expected $SET_IP_SCRIPT to exist and be executable."

# ── Plan summary ─────────────────────────────────────────────────────────────
step "Plan"
log  "Network:     $NETWORK"
log  "Target:      $TARGET$([[ "$SIMULATORS" -gt 1 ]] && echo " ×$SIMULATORS")"
log  "Wallet dir:  $WALLET_MOBILE_DIR"
if [[ "$NETWORK" == "sandbox" ]]; then
  log "Will spawn:  anvil → aztec sandbox → backend servers (self-deploying) → Metro;  then run iOS build here"
else
  log "Will spawn:  backend servers → Metro;                   then run iOS build here"
fi

# ── 1. Prepare .env ──────────────────────────────────────────────────────────
# Must happen before Metro starts and before `expo run:ios` reads .env, since
# both bake EXPO_PUBLIC_* values into their bundles at startup.
step "1  Applying $NETWORK profile + device IP to .env"
apply_env_profile
"$SET_IP_SCRIPT"

# ── 2. (sandbox only) Boot anvil + aztec, wait for readiness ─────────────────
# Skip each spawn if its port already has a listener — the user has one
# running from a previous `dev-up.sh` invocation and we don't need a second
# Terminal window for the same process.
#
# The anvil MUST bind 127.0.0.1, not 0.0.0.0: the aztec CLI wrapper spawns its
# own plain `anvil --silent` for `start --local-network` no matter what
# --l1-rpc-urls says. Against a 127.0.0.1 bind that spawn dies on EADDRINUSE
# and loopback traffic reaches our odyssey anvil; against a wildcard bind
# macOS lets the wrapper's anvil take 127.0.0.1:8545 and shadow ours for all
# localhost clients — the node then deploys L1 contracts on a chain without
# the P-256 precompile. Physical devices reach the L1 through a socat LAN
# forward instead (step 2c).
if [[ "$NETWORK" == "sandbox" ]]; then
  if port_in_use 8545; then
    step "2a Reusing L1 already listening on localhost:8545 (can't verify it's --odyssey; the account-service gasless path needs the P-256 precompile)"
  else
    step "2a Starting anvil (--odyssey) in a new Terminal window"
    spawn_terminal "[obsidion] anvil" "$REPO_ROOT" "anvil --odyssey --host 127.0.0.1 --port 8545 --chain-id 31337"
    log "Waiting for anvil to respond on localhost:8545 (up to 30s)..."
    if wait_for_anvil 30; then
      printf '\n'
      log "anvil is up."
    else
      printf '\n'
      fail "anvil did not become ready within 30s. Check the anvil window for errors."
    fi
  fi

  if sandbox_is_up; then
    step "2b Aztec sandbox already running on localhost:8080 — skipping spawn"
  else
    # Reap bb workers orphaned by a crashed prior sandbox — they hold shared bb
    # resources that can interfere with a fresh node. Safe here: reaching this
    # branch means no healthy sandbox is on 8080.
    pkill -f "bb msgpack run" 2>/dev/null || true
    # The node must NOT be hosted by a Terminal window: macOS App Nap/QoS
    # throttles window-hosted processes and the node reliably wedges at
    # world-state init (never binds 8080; a detached boot takes ~30s). Run it
    # detached with logs to a file; the window only tails the log.
    AZTEC_LOG="${TMPDIR:-/tmp}/obsidion-aztec-sandbox.log"
    : > "$AZTEC_LOG"
    step "2b Starting Aztec sandbox detached (attached to localhost:8545; logs tailed in a new Terminal window)"
    nohup aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545 >> "$AZTEC_LOG" 2>&1 &
    spawn_terminal "[obsidion] aztec sandbox (logs)" "$REPO_ROOT" "tail -f '$AZTEC_LOG'"

    log "Waiting for sandbox to respond on localhost:8080 (up to 300s; a detached boot typically takes ~30s)..."
    if wait_for_sandbox 300; then
      printf '\n'
      log "Sandbox is up."
    else
      printf '\n'
      fail "Sandbox did not become ready within 300s. Check the aztec log window ($AZTEC_LOG)."
    fi
  fi

  # 2c. Physical device: forward the LAN interface to the loopback-bound anvil.
  if [[ "$TARGET" == "device" ]]; then
    if lsof -nP -iTCP:8545 -sTCP:LISTEN 2>/dev/null | grep -q socat; then
      step "2c socat LAN forward already running — skipping spawn"
    else
      command -v socat >/dev/null \
        || fail "socat not found in PATH — required to expose the L1 to a physical device (brew install socat)."
      LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || true)"
      [[ -n "$LAN_IP" ]] || fail "No LAN IP on en0 — needed to forward the L1 to the device."
      step "2c Starting socat LAN forward ($LAN_IP:8545 → 127.0.0.1:8545) in a new Terminal window"
      spawn_terminal "[obsidion] socat l1 forward" "$REPO_ROOT" "socat TCP-LISTEN:8545,bind=$LAN_IP,fork,reuseaddr TCP:127.0.0.1:8545"
    fi
  fi
fi

# ── 3. Backend servers ───────────────────────────────────────────────────────
# The reuse signal is the SELECTED network's profile document answering on 8083 —
# not a raw port check, which would adopt the other launcher's config-service
# serving the wrong directory. For a clean restart the user can close the
# existing backend window manually.
SERVERS_CMD="$SERVERS_SCRIPT"
if [[ "$NETWORK" == "sandbox" ]]; then
  [[ "$WITH_ENCLAVE" == "1" ]] && SERVERS_CMD+=" --with-enclave"
  [[ "$FORCE_DEPLOY" == "1" ]] && SERVERS_CMD+=" --force-deploy"
fi
if backend_ready; then
  step "3  Backend servers already running ($NETWORK profile answering on 8083) — skipping spawn"
  if [[ "$FORCE_DEPLOY" == "1" ]]; then
    warn "--force-deploy has no effect on an already-running backend — close its window and re-run."
  fi
else
  if port_in_use 8083; then
    warn "Port 8083 is serving something other than the $NETWORK profile — close the other backend window (the sandbox and testnet launchers both bind it) and re-run if the spawn below fails."
  fi
  step "3  Starting backend servers in a new Terminal window ($NETWORK)"
  spawn_terminal "[obsidion] backend ($NETWORK)" "$WALLET_MOBILE_DIR" "$SERVERS_CMD"
fi

# Wait until the profile document answers before building the app, so it doesn't
# boot against a half-deployed backend. On sandbox the first run deploys the
# oxide stack + Obsidion contracts (Noir compiles + proving — several minutes cold).
if ! backend_ready; then
  log "Waiting for backend readiness (the $NETWORK profile on 8083; a first sandbox run deploys contracts, up to 30min)..."
  if wait_for_backend 1800; then
    printf '\n'
    log "Backend is ready."
  else
    printf '\n'
    fail "Backend not ready within 30min. Check the backend window for errors."
  fi
fi

# ── 4. Metro ─────────────────────────────────────────────────────────────────
# Metro binds 8081; if something's already there it's almost certainly a
# previous Metro instance. Skip the spawn so we don't stack two Metro
# windows that fight over the same port.
if port_in_use 8081; then
  step "4  Metro already running on localhost:8081 — skipping spawn"
else
  step "4  Starting Metro in a new Terminal window"
  # EXPO_NO_METRO_LAZY: PXE init import()s @aztec/protocol-contracts artifacts; with lazy
  # bundling Metro serves them as split bundles, whose dev-mode registration dies with
  # "Expected HMRClient.setup() call at startup". Folding them into the main bundle avoids it.
  spawn_terminal "[obsidion] metro" "$WALLET_MOBILE_DIR" "EXPO_NO_METRO_LAZY=1 pnpm start --reset-cache"
  # `pnpm start` typechecks (tsc --noEmit) before expo binds 8081 — a minute or more.
  # Without a real wait, step 5's `expo run:ios` finds no dev server, starts a SECOND
  # Metro in this terminal, and the window's Metro then dies on EADDRINUSE.
  log "Waiting for Metro to serve on 8081 (pnpm start typechecks first; up to 300s)..."
  if wait_for_metro 300; then
    printf '\n'
    log "Metro is up."
  else
    printf '\n'
    fail "Metro did not become ready within 300s. Check the metro window for errors."
  fi
fi

# ── 5. iOS build (this terminal) ─────────────────────────────────────────────
step "5  Building and launching the iOS app ($TARGET$([[ "$SIMULATORS" -gt 1 ]] && echo " ×$SIMULATORS"))"
log "From here on, this terminal is the iOS build log."
log "Backend servers, Metro$([[ "$NETWORK" == "sandbox" ]] && echo ", and the Aztec sandbox") are running in their own windows."
cd "$WALLET_MOBILE_DIR"
if [[ "$TARGET" == "device" ]]; then
  exec npx expo run:ios --device
elif [[ "$SIMULATORS" -le 1 ]]; then
  exec npx expo run:ios
fi

# Multi-simulator: pick the target sims (booted first, boot more as needed), build once against
# the first, then fan the installed bundle out to the rest. All sims share the one Metro, and
# each keeps its own storage — separate wallet users for p2p testing.
SIM_UDIDS=(); SIM_NAMES=()
while IFS='|' read -r state udid name; do
  [[ ${#SIM_UDIDS[@]} -ge $SIMULATORS ]] && break
  if [[ "$state" != "Booted" ]]; then
    log "Booting simulator: $name"
    xcrun simctl bootstatus "$udid" -b >/dev/null
  fi
  SIM_UDIDS+=("$udid"); SIM_NAMES+=("$name")
done < <(list_iphone_sims)
(( ${#SIM_UDIDS[@]} >= SIMULATORS )) \
  || fail "Only ${#SIM_UDIDS[@]} available iPhone simulator(s); need $SIMULATORS (add device types in Xcode → Devices and Simulators)."
open -a Simulator

log "Building on ${SIM_NAMES[0]}..."
npx expo run:ios --device "${SIM_UDIDS[0]}"

APP_BUNDLE_ID="xyz.obsidion.mobile"
APP_PATH="$(xcrun simctl get_app_container "${SIM_UDIDS[0]}" "$APP_BUNDLE_ID" app)" \
  || fail "App not installed on ${SIM_NAMES[0]} after the build — check the expo run:ios output above."
# Same dev-client deep link expo used for the first sim; Metro is reachable from sims via the
# host's IP (written to .env by set-device-ip.sh) or plain localhost.
DEV_IP="$(grep '^EXPO_PUBLIC_DEV_MACHINE_IP=' "$WALLET_MOBILE_DIR/.env" | head -1 | cut -d= -f2 || true)"
DEV_CLIENT_URL="exp+zkmoney://expo-development-client/?url=http%3A%2F%2F${DEV_IP:-localhost}%3A8081"

step "6  Fanning out to the remaining $((SIMULATORS - 1)) simulator(s)"
for (( i = 1; i < SIMULATORS; i++ )); do
  log "Installing and launching on ${SIM_NAMES[$i]}"
  xcrun simctl install "${SIM_UDIDS[$i]}" "$APP_PATH"
  xcrun simctl openurl "${SIM_UDIDS[$i]}" "$DEV_CLIENT_URL"
done

# A launch racing a fresh install is sometimes dropped (the app never comes up); nudge any sim
# left without a running app. grep -c (not -q) so the writer is never SIGPIPEd under pipefail.
sleep 8
for (( i = 0; i < SIMULATORS; i++ )); do
  if ! xcrun simctl spawn "${SIM_UDIDS[$i]}" launchctl list 2>/dev/null | grep -c "$APP_BUNDLE_ID" >/dev/null; then
    warn "App not running on ${SIM_NAMES[$i]} — relaunching."
    xcrun simctl openurl "${SIM_UDIDS[$i]}" "$DEV_CLIENT_URL"
  fi
done
log "App running on: ${SIM_NAMES[*]}"
