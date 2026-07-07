#!/usr/bin/env bash
# v4 → v5 alpha-account migration e2e, end to end:
#
#   1. bring up the dual-rollup harness (vendor/oxide/migration/harness): one anvil L1,
#      v4 rollup canonical on :8080, v5 rollup registered on :8081
#   2. prepare a v4-pinned worktree of this repo (branch $V4_REF, own node_modules —
#      two Aztec versions can never share one dependency tree)
#   3. asserted seed (v4 tree, :8080): alpha account funded with portal-backed
#      AssertedToken (the constrained-delivery token — the suite's only substrate)
#      via a real L1 deposit → L2 claim, plus transfers
#   4. governance cutover, then v4-exit (freeze + frozen-notes escape to L1)
#   5. migration.test.ts + reclaim.test.ts in THIS tree against :8081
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

# Ensure the v4 tree's @aztec/pxe carries the on-demand note-sync patch (adds public
# `syncContractNotes`) — a superset of the autoSync patch the alpha branch already ships. The
# paylink-escrow exit reads the escrow's AssertedNote out of the PXE note store via this method.
# Copy this tree's canonical patch in and reinstall so pnpm re-applies from pristine. Idempotent:
# skipped once the installed PXE already exposes the method.
V4_PXE_PATCH="$REPO_ROOT/patches/@aztec__pxe@4.3.0.patch"
if [[ -f "$V4_PXE_PATCH" ]] &&
  ! grep -rqs "syncContractNotes" "$V4_TREE"/node_modules/.pnpm/@aztec+pxe@*/node_modules/@aztec/pxe/dest/pxe.js; then
  log "applying syncContractNotes PXE patch in v4 tree (reinstall to re-apply)"
  mkdir -p "$V4_TREE/patches"
  cp "$V4_PXE_PATCH" "$V4_TREE/patches/@aztec__pxe@4.3.0.patch"
  (cd "$V4_TREE" && pnpm install --no-frozen-lockfile)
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

# ---------------------------------------------------------------- 3. asserted seed on v4
# AssertedToken (the constrained-delivery token) is the ONLY substrate in this suite.
ASSERTED_HANDOFF="$STATE_DIR/asserted-handoff.json"
PXE_DIR="$V4_TREE/packages/sdk/pxe-migration-asserted"
mkdir -p "$V4_TREE/packages/sdk/test/migration" "$STATE_DIR"

# Forge artifacts (loadMockERC20Artifact reads out/); l1-bridge's pnpm build is tsc-only.
if [[ ! -f "$V4_TREE/packages/l1-bridge/out/StealthDeposit.t.sol/MockERC20.json" ]]; then
  log "forge build in v4 l1-bridge"
  (cd "$V4_TREE/packages/l1-bridge" && forge build)
fi

# Escape-door circuit artifact (proof-generation input; gitignored upstream). Gate on
# bytecode, not file presence — a failed compile can leave an empty {} stub. Direct
# nargo compile: bootstrap.sh needs a yarn-layout aztec CLI this pnpm tree lacks, and
# its bb write_vk step only feeds verifier regen (the .sol verifier is committed).
ESC_JSON="$V4_TREE/vendor/oxide/noir-projects/frozen_notes_escape_door/target/frozen_notes_escape_door.json"
if ! jq -e '.bytecode' "$ESC_JSON" >/dev/null 2>&1; then
  log "compiling frozen_notes_escape_door circuit (aztec-nargo $V4_VER)"
  (cd "$V4_TREE/vendor/oxide/noir-projects/frozen_notes_escape_door" &&
    "$HOME/.aztec/versions/$V4_VER/bin/aztec-nargo" compile --silence-warnings \
      --package frozen_notes_escape_door)
  jq -e '.bytecode' "$ESC_JSON" >/dev/null || die "escape-door circuit compile produced no bytecode"
fi

cp "$SDK_DIR/test/migration/oxideStackHarness.ts" \
  "$SDK_DIR/test/migration/v4-asserted-seed.test.ts" \
  "$SDK_DIR/test/migration/v4-exit.test.ts" \
  "$V4_TREE/packages/sdk/test/migration/"
# The exit test consumes the user-perspective migration steps from the SDK service, which the
# alpha branch doesn't have — copy it in (dual-tree source-compatible, like the harness).
cp "$SDK_DIR/src/services/MigrationService.ts" "$V4_TREE/packages/sdk/src/services/"
# Paylink escrow note-discovery adapter (NoteDao → NullificationEffectData) is ch/v5-only; the exit
# test imports it. Dual-tree source-compatible (only oxide hash helpers + the patched PXE method).
cp "$SDK_DIR/src/services/paylink/paylinkEscrowNotes.ts" "$V4_TREE/packages/sdk/src/services/paylink/"

if [[ -f "$ASSERTED_HANDOFF" && "${FORCE_SEED:-0}" != "1" ]]; then
  log "asserted handoff exists, skipping phase-2 seed"
else
  log "phase-2 seed: portal-backed AssertedToken balance on v4"
  (cd "$V4_TREE/packages/sdk" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_ASSERTED_SEED=1 \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    MIGRATION_PXE_DIR="$PXE_DIR" \
    npx vitest run test/migration/v4-asserted-seed.test.ts)
fi
[[ -f "$ASSERTED_HANDOFF" ]] || die "phase-2 seed did not produce $ASSERTED_HANDOFF"

# ---------------------------------------------------------------- 5. cutover
log "governance cutover (make upgrade; idempotent)"
make -C "$HARNESS_DIR" upgrade

# ---------------------------------------------------------------- 6. phase 2: exit from demoted v4
# The exit runs in the v4-pinned Node subprocess (pure Node, native bindings — two
# Aztec versions can't share one node_modules, so the v4 side stays out-of-process).
if jq -e '.exitedAmount' "$ASSERTED_HANDOFF" >/dev/null 2>&1; then
  log "exit already recorded, skipping frozen-notes escape"
else
  log "phase-2 exit: freeze v4 portal + frozen-notes escape to L1"
  (cd "$V4_TREE/packages/sdk" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_EXIT=1 \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    npx vitest run test/migration/v4-exit.test.ts)
fi
jq -e '.exitedAmount' "$ASSERTED_HANDOFF" >/dev/null || die "exit did not record exitedAmount"

# ---------------------------------------------------------------- 7. v5 suite + reclaim
log "running v5 migration suite + reclaim (:8081)"
(cd "$SDK_DIR" &&
  AZTEC_NODE_URL="http://localhost:8081" \
  MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
  MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
  npx vitest run test/migration/migration.test.ts test/migration/reclaim.test.ts)

log "done — key continuity + exit-and-reclaim verified: v4 balance lives on v5"
