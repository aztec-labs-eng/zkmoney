#!/usr/bin/env bash
# v4 → v5 alpha-account migration e2e, end to end:
#
#   1. bring up the dual-rollup harness (vendor/oxide/migration/harness): one anvil L1,
#      v4 rollup canonical on :8080, v5 rollup registered on :8081
#   2. prepare a v4-pinned worktree of this repo (branch $V4_REF, own node_modules —
#      two Aztec versions can never share one dependency tree)
#   3. seed: run v4-seed.test.ts INSIDE the v4 tree against :8080 (creates an alpha
#      account, sends a few transfers, writes state/handoff.json)
#   4. run migration.test.ts in THIS tree against :8081 (cutover + v5 assertions)
#
# Every step is idempotent; re-running skips completed work. See README.md for
# prerequisites (docker, foundry, jq, both aztec-up toolchains).
#
# Env overrides:
#   V4_TREE       path to the v4 worktree   (default: <repo>/../obsidion-wallet-migration-v4)
#   V4_REF        git ref for the v4 tree   (default: alpha)
#   HARNESS_DIR   harness location          (default: <repo>/vendor/oxide/migration/harness)
#   FORCE_SEED=1  re-seed even if a handoff exists (new random account, fresh handoff)
set -euo pipefail

SDK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "$SDK_DIR/../.." && pwd)"
HARNESS_DIR="${HARNESS_DIR:-$REPO_ROOT/vendor/oxide/migration/harness}"
V4_REF="${V4_REF:-alpha}"
V4_TREE="${V4_TREE:-$REPO_ROOT/../obsidion-wallet-migration-v4}"
STATE_DIR="$SDK_DIR/test/migration/state"
HANDOFF="$STATE_DIR/handoff.json"

log() { printf '\033[1;35m[migration]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[migration] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

aztec_ver() { # aztec_ver <package.json> — @aztec/aztec.js pin, leading "v" stripped
  grep -m1 '"@aztec/aztec.js"' "$1" | sed -E 's/.*: *"v?([^"]+)".*/\1/'
}

if [[ "${1:-}" == "--down" ]]; then
  make -C "$HARNESS_DIR" down
  exit 0
fi

V5_VER="$(aztec_ver "$SDK_DIR/package.json")"
[[ -n "$V5_VER" ]] || die "could not read @aztec/aztec.js version from $SDK_DIR/package.json"

# ---------------------------------------------------------------- 1. harness up
# Pin the harness's v5 side to the SDK's Aztec pin (lib.sh defaults to an older
# nightly). NOTE: a $HARNESS_DIR/.env would override these exports.
export AZTEC_VERSION_V5="$V5_VER"
export AZTEC_IMAGE_V5="aztecprotocol/aztec:$V5_VER"

# `make up` is idempotent only from a CLEAN state — on a live harness it re-deploys
# a second rollup set and wipes addresses.json. Skip it when the current state is
# healthy: recorded registry has code on this anvil AND both nodes answer /status.
harness_healthy() {
  local addr="$HARNESS_DIR/state/addresses.json" reg
  [[ -f "$addr" ]] || return 1
  reg="$(jq -r '.registry // empty' "$addr")"
  [[ -n "$reg" && "$(cast code "$reg" --rpc-url http://localhost:8545 2>/dev/null)" != "0x" ]] || return 1
  curl -sf http://localhost:8080/status >/dev/null && curl -sf http://localhost:8081/status >/dev/null
}
if harness_healthy; then
  log "harness already up and healthy, skipping 'make up'"
else
  log "harness up (v5 = $V5_VER)"
  make -C "$HARNESS_DIR" up
fi

# ---------------------------------------------------------------- 2. v4 worktree
if [[ ! -d "$V4_TREE" ]]; then
  log "creating v4 worktree at $V4_TREE (ref $V4_REF)"
  git -C "$REPO_ROOT" worktree add "$V4_TREE" "$V4_REF"
fi
V4_VER="$(aztec_ver "$V4_TREE/packages/sdk/package.json")"
log "v4 tree pins Aztec $V4_VER"

if [[ ! -f "$V4_TREE/vendor/oxide/bootstrap.sh" && -f "$V4_TREE/.gitmodules" ]]; then
  # Clone from the main checkout's local oxide (SSH to the private remote is
  # typically denied); the alpha-pinned commit is present in the local history.
  log "initializing vendor/oxide submodule in v4 tree (from local clone)"
  git -C "$V4_TREE" -c protocol.file.allow=always \
    -c submodule.vendor/oxide.url="$REPO_ROOT/vendor/oxide" \
    submodule update --init vendor/oxide ||
    die "vendor/oxide submodule init failed — the alpha-pinned oxide commit must exist in $REPO_ROOT/vendor/oxide"
fi

if [[ ! -d "$V4_TREE/node_modules" ]]; then
  log "pnpm install in v4 tree"
  (cd "$V4_TREE" && pnpm install)
fi

# Artifacts are cached per worktree; the version marker catches the stale-artifact
# case (Aztec pin changed → embedded vks are the wrong bb format) that a bare
# existence check can't.
ART_MARKER="$V4_TREE/packages/contracts/src/artifacts/target/.aztec-version"
if [[ ! -f "$V4_TREE/packages/contracts/src/artifacts/target/wonderland_token/token_contract-Token.json" ]] ||
  [[ "$(cat "$ART_MARKER" 2>/dev/null)" != "$V4_VER" ]]; then
  log "compiling v4 Noir contracts (VERSION=$V4_VER, needs aztec-up install $V4_VER; ~10-20min)"
  (cd "$V4_TREE" && PATH="$HOME/.aztec/versions/$V4_VER/bin:$PATH" VERSION="$V4_VER" pnpm build-contracts)
  mkdir -p "$(dirname "$ART_MARKER")" && printf '%s' "$V4_VER" > "$ART_MARKER"
fi

if [[ ! -d "$V4_TREE/packages/sdk/dist" ]]; then
  log "building v4 sdk chain"
  (cd "$V4_TREE/packages/sdk" && pnpm build)
fi

# ---------------------------------------------------------------- 3. seed on v4
if [[ -f "$HANDOFF" && "${FORCE_SEED:-0}" != "1" ]]; then
  log "handoff exists, skipping seed (FORCE_SEED=1 to re-seed)"
else
  # Seed must run while v4 is canonical, i.e. before migration.test.ts's cutover step
  # on a fresh harness (on re-runs after a cutover it still works: node-v4 keeps
  # sequencing its own rollup).
  mkdir -p "$V4_TREE/packages/sdk/test/migration" "$STATE_DIR"
  cp "$SDK_DIR/test/migration/v4-seed.test.ts" "$V4_TREE/packages/sdk/test/migration/"
  log "seeding alpha account activity on v4 (:8080)"
  (cd "$V4_TREE/packages/sdk" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_SEED=1 \
    MIGRATION_HANDOFF="$HANDOFF" \
    npx vitest run test/migration/v4-seed.test.ts)
fi
[[ -f "$HANDOFF" ]] || die "seed did not produce $HANDOFF"

# ---------------------------------------------------------------- 4. migrate to v5
log "running v5 migration suite (:8081)"
(cd "$SDK_DIR" &&
  AZTEC_NODE_URL="http://localhost:8081" \
  MIGRATION_HANDOFF="$HANDOFF" \
  MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
  npx vitest run test/migration/migration.test.ts)

log "done — v4-seeded account re-established and transacting on v5"
