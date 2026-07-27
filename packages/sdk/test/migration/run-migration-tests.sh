#!/usr/bin/env bash
# v4 → v5 alpha-account migration e2e, end to end:
#
#   1. bring up the dual-rollup harness (test/migration/harness): one anvil L1,
#      v4 rollup canonical on :8080, v5 rollup registered on :8081
#   2. ensure the v4 snapshot exists (scripts/snapshot-v4.sh cuts it if absent) and
#      npm-install it under packages/mobile/generations/v4 — the v4 phases run against
#      this committed-reproduced snapshot, NOT a test-time worktree build. Living test
#      helpers are vendored into generations/v4/tests/_vendored.
#   3. asserted seed (generations/v4/tests, :8080): alpha account funded with portal-backed
#      AssertedToken (the constrained-delivery token — the suite's only substrate)
#      via a real L1 deposit → L2 claim, plus transfers
#   4. governance cutover, then v4-exit (freeze + frozen-notes escape to L1)
#   5. migration.test.ts + reclaim.test.ts in THIS tree against :8081
#
# v4 and v5 suites run concurrently from one checkout — separate dependency roots
# (generations/v4 vs the workspace), separate ports (:8080 / :8081), separate PXE
# state. Every step is idempotent; re-running skips completed work. See README.md
# for prerequisites (docker, foundry, jq, both aztec-up toolchains).
#
# The alpha worktree ($V4_TREE) is used only as the snapshot factory (by
# scripts/snapshot-v4.sh) and as the source of the frozen v4 test helpers — never
# built or installed in the test path.
#
# Env overrides:
#   V4_TREE       path to the v4 worktree   (default: <repo>/../obsidion-wallet-migration-v4)
#   V4_REF        git ref for the v4 tree   (default: alpha)
#   HARNESS_DIR   harness location          (default: packages/sdk/test/migration/harness)
#   FORCE_SEED=1  re-seed even if a handoff exists (new random account, fresh handoff)
set -euo pipefail

SDK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "$SDK_DIR/../.." && pwd)"
HARNESS_DIR="${HARNESS_DIR:-$SDK_DIR/test/migration/harness}"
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
# Pin the harness's v5 side to the SDK's Aztec pin (lib.sh defaults match, but a
# $HARNESS_DIR/.env would otherwise win — export so the runner always wins).
export AZTEC_VERSION_V5="$V5_VER"
export AZTEC_IMAGE_V5="aztecprotocol/aztec:$V5_VER"
export DRIVER_VERSION="$V5_VER"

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

# ---------------------------------------------------------------- 2. v4 snapshot
# The v4 phases run against the committed-reproduced snapshot under
# generations/v4 (no in-tree v4 sdk build, no test-time worktree checkout). The
# snapshot itself is cut by scripts/snapshot-v4.sh, which owns the heavy work
# (worktree + oxide bootstrap + Noir compile). Here we only ensure it exists,
# npm-install it, and vendor the living test helpers into it.
SNAP="$REPO_ROOT/packages/mobile/generations/v4"
V4_TESTS="$SNAP/tests"
if [[ ! -f "$SNAP/sdk/package.json" || ! -f "$SNAP/SNAPSHOT.json" ]]; then
  log "v4 snapshot absent — cutting it (scripts/snapshot-v4.sh; heavy first run)"
  "$REPO_ROOT/scripts/snapshot-v4.sh"
fi
V4_VER="$(jq -r '.aztecVersion' "$SNAP/SNAPSHOT.json")"
log "v4 snapshot pins Aztec $V4_VER (alpha $(jq -r '.sourceCommit[0:9]' "$SNAP/SNAPSHOT.json"))"

if [[ ! -d "$SNAP/node_modules/@obsidion/sdk-impl-v4" ]]; then
  log "npm ci in the v4 snapshot (installs + applies the syncContractNotes PXE patch)"
  (cd "$SNAP" && npm ci 2>/dev/null || npm install)
fi

# TEMP diagnostic for the CI _chain_id witness failure (remove with the fix): report which
# builder generation the snapshot carries and log every refund input map + module URL at run time.
NI="$SNAP/oxide/yarn-project/refund-proof/dest/frozen_notes_refund/noir_input.js"
log "diag: snapshot noir_input.js _chain_id count = $(grep -c '_chain_id' "$NI" 2>/dev/null || echo MISSING)"
log "diag: node_modules refund-proof resolution = $(readlink "$SNAP/node_modules/@oxide/refund-proof" 2>/dev/null || echo not-a-symlink)"
node -e '
  const fs = require("fs");
  const f = process.argv[1] + "/oxide/yarn-project/refund-proof/dest/index.js";
  let s = fs.readFileSync(f, "utf8");
  if (!s.includes("[diag]")) {
    s = s.replace(/const inputMap = ([A-Za-z]+)\(input\);/g,
      "const inputMap = $1(input); console.error(\"[diag]\", Object.keys(inputMap).join(\",\"), \"||\", import.meta.url);");
    fs.writeFileSync(f, s);
  }
  console.log("[diag] instrumented sites:", (s.match(/\[diag\]/g) || []).length - 1);
' "$SNAP"

# Vendor the LIVING test helpers into generations/v4/tests/_vendored/ (gitignored
# — this repo's code, not frozen snapshot content). Two provenances: the ch/v5
# dual-tree files come from this branch; the shared v4 helpers come frozen with
# the alpha sources (the snapshot cut leaves an alpha worktree at $V4_TREE). All
# deep `../../src/...` imports rewrite to the snapshot's @obsidion/sdk-impl-v4
# export surface. See DESIGN.md §3.4 (generation coexistence).
log "vendoring v4 test helpers into $V4_TESTS/_vendored"
V="$V4_TESTS/_vendored"
rm -rf "$V"; mkdir -p "$V/migration" "$V/utils/tee" "$V/services/paylink"
cp "$SDK_DIR/test/migration/oxideStackHarness.ts" "$V/migration/"
# The production inbox sibling-path builder imports only @aztec/* (resolves in the snapshot), so
# the vendor rewrite is a no-op — the exit spec drives the real builder, not a hand-synced copy.
cp "$SDK_DIR/src/services/inboxSiblingPath.ts" "$V/migration/"
# The enumerator is dependency-free by design (type-only import, erased at transform), so the
# exit spec can drive the REAL front-core enumerator in the v4 subprocess.
cp "$REPO_ROOT/packages/front-core/src/core/services/deposits/refundableDeposits.ts" "$V/migration/"
# The PRODUCTION deposit-exit enumeration surface: front-core's candidate provider plus the sdk
# L1 log readers it binds (`createDepositExitL1Reads`). The provider's `@obsidion/sdk` import is
# rewritten to a shim over the vendored readers + DepositExitError (the snapshot's
# @obsidion/sdk-impl-v4 predates them).
cp "$REPO_ROOT/packages/front-core/src/core/services/deposits/depositExitCandidates.ts" "$V/migration/"
cp "$SDK_DIR/src/services/sipaClaim.ts" "$V/migration/"
cat > "$V/migration/sdkExitShim.ts" <<'EOF'
// Generated by run-migration-tests.sh: the vendored realm's stand-in for the "@obsidion/sdk"
// surface depositExitCandidates.ts needs.
export { readSweepEvents, readDepositMessageKey } from "./sipaClaim.js"
export { DepositExitError } from "../services/DepositExitError.js"
EOF
cp "$SDK_DIR/src/services/MigrationService.ts" "$V/services/"
cp "$SDK_DIR/src/services/DepositExitError.ts" "$V/services/"
cp "$SDK_DIR/src/services/paylink/paylinkEscrowNotes.ts" "$V/services/paylink/"
# The version-agnostic v4 GenerationStack adapter (front-core, DTO-only — its
# @obsidion/core/types import is type-only and erased at transform, so it runs
# unchanged against the v4 snapshot). The exit spec drives the real v4 stack
# through this shared factory, not a hand-inlined literal.
cp "$REPO_ROOT/packages/front-core/src/core/migration/v4GenerationStack.ts" "$V/migration/"
[[ -d "$V4_TREE/packages/sdk" ]] ||
  die "alpha worktree missing at $V4_TREE — needed for the frozen v4 test helpers; run scripts/snapshot-v4.sh first"
for f in test/utils/assertedTokenOxideSandbox.ts test/utils/helper.ts test/utils/constants.ts; do
  cp "$V4_TREE/packages/sdk/$f" "$V/utils/" 2>/dev/null || true
done
cp "$V4_TREE/packages/sdk/test/utils/tee/ITEESigner.ts" "$V/utils/tee/"
cp "$V4_TREE/packages/sdk/test/utils/tee/registerTeeSigner.ts" "$V/utils/tee/"
cp "$V4_TREE/packages/sdk/test/utils/tee/oxidePortalHarness.ts" "$V/utils/tee/"
cp "$V4_TREE/packages/sdk/test/utils/tee/gen_test_attestation.ts" "$V/utils/tee/"
cp "$V4_TREE/packages/sdk/test/utils/tee/deploy_test_cert_manager.ts" "$V/utils/tee/"
# computeStealthRecipientHash lives under src/ but is NOT exported from the sdk root the generic
# src-rewrite collapses to; vendor the leaf and point the import at the copy.
cp "$V4_TREE/packages/sdk/src/oxide/contentHash.ts" "$V/utils/" 2>/dev/null || true
python3 - "$V" <<'PY'
import re, os, sys
for root, _, files in os.walk(sys.argv[1]):
    for f in files:
        if not f.endswith(".ts"): continue
        p = os.path.join(root, f); s = open(p).read()
        s = re.sub(r'from "@obsidion/sdk"', 'from "./sdkExitShim.js"', s)
        s = re.sub(r'from "(\.\./)+src/oxide/contentHash\.js"', 'from "./contentHash.js"', s)
        s = re.sub(r'from "(\.\./)+src/utils/helper\.js"', 'from "@obsidion/sdk-impl-v4/utils/helper.js"', s)
        s = re.sub(r'from "(\.\./)+src/obsidion/ObsidionWalletTest\.js"', 'from "@obsidion/sdk-impl-v4/test"', s)
        s = re.sub(r'from "(\.\./)+src/obsidion/ObsidionWalletBackend\.js"', 'from "@obsidion/sdk-impl-v4/backend"', s)
        s = re.sub(r'from "(\.\./)+src/[^"]*"', 'from "@obsidion/sdk-impl-v4"', s)
        open(p, "w").write(s)
PY

# ---------------------------------------------------------------- 3. asserted seed on v4
# AssertedToken (the constrained-delivery token) is the ONLY substrate in this suite.

# A just-booted rollup prices L2 gas ~40000x its floor (it tracks the L1 base fee, which collapses
# once the deploy burst clears) and only walks down as blocks are produced — a quiet chain stays
# expensive indefinitely. The seed caps its fees at 1.5x the FLOOR, so seeding into the descent dies
# with "maxFeesPerGas.feePerL2Gas must be greater than or equal to gasFees.feePerL2Gas". Each smoke
# run mines one block; loop until the price is back under that cap. Two traps: the descent plateaus
# for several blocks at a time (so "stopped falling" is not "reached the floor"), and near genesis a
# single at-floor reading can still bounce back up as the price converges — which strands the seed's
# cap, built from the low read, against a rebounded price. So require the floor to HOLD across
# consecutive blocks. Default target = 1.5x this harness's floor (10_200_000), the multiplier
# GasSettings applies; override for a harness that prices L2 gas differently.
V4_GAS_PRICE_TARGET="${V4_GAS_PRICE_TARGET:-15300000}"
V4_GAS_PRICE_HOLD="${V4_GAS_PRICE_HOLD:-3}"
v4_gas_price() {
  curl -s -m 5 -X POST http://localhost:8080 -H "Content-Type: application/json" \
    -d '{"jsonrpc":"2.0","method":"node_getCurrentMinFees","params":[],"id":1}' | jq -r '.result.feePerL2Gas'
}
settle_v4_gas_price() {
  local cur n=0 hold=0
  while :; do
    cur="$(v4_gas_price)"
    [[ -n "$cur" && "$cur" != "null" ]] || die "could not read the v4 gas price"
    if (( cur <= V4_GAS_PRICE_TARGET )); then
      (( ++hold >= V4_GAS_PRICE_HOLD )) && { log "v4 gas price settled at $cur (held $hold blocks)"; return 0; }
    else
      (( hold > 0 )) && log "v4 gas price bounced back to $cur — restarting the hold"
      hold=0
    fi
    (( n++ < 20 )) || die "v4 gas price never held at/below $V4_GAS_PRICE_TARGET (last $cur) after $((n - 1)) blocks"
    log "v4 gas price $cur (hold $hold/$V4_GAS_PRICE_HOLD) — mining a block ($n)"
    "$HARNESS_DIR/scripts/smoke.sh" v4 >/dev/null 2>&1 || die "smoke failed while settling the gas price"
  done
}

ASSERTED_HANDOFF="$STATE_DIR/asserted-handoff.json"
PXE_DIR="$SNAP/pxe-migration-asserted"
mkdir -p "$STATE_DIR"

# A handoff missing any seeded deposit type predates that leg's coverage — reseed so the exit legs
# can't be silently skipped by stale state. Keep this list in sync with the deposit types the seed
# writes (unclaimed/funding/dave/erin); dave rides a genuine SIPA sweep co-signed by a RemoteTeeSigner,
# so its sipaAddress and the enclaveEncryptionSeed must be present too.
if [[ -f "$ASSERTED_HANDOFF" && "${FORCE_SEED:-0}" != "1" ]] &&
  jq -e '.unclaimedDeposit and .fundingDeposit and .daveDeposit.sipaAddress and .enclaveEncryptionSeed and .erinDeposit' "$ASSERTED_HANDOFF" >/dev/null 2>&1; then
  log "asserted handoff exists, skipping phase-2 seed"
else
  # A fresh seed must not reuse PXE state from an older chain instance — a stale store anchors
  # simulations on pruned block hashes ("Block ... not found ... reorg has occurred"). A leftover
  # prove-ceiling from a previous staged run (released only by a completed exit) would cap v4
  # proving and deadlock this seed's proven-absorption waits — the fresh seed stages its own.
  rm -rf "$PXE_DIR"
  rm -f "$HARNESS_DIR"/state/prove-ceiling-*
  settle_v4_gas_price
  log "phase-2 seed: portal-backed AssertedToken balance on v4 (snapshot @ :8080)"
  (cd "$V4_TESTS" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_ASSERTED_SEED=1 \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    MIGRATION_PXE_DIR="$PXE_DIR" \
    MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
    npx vitest run v4-asserted-seed.test.ts)
fi
[[ -f "$ASSERTED_HANDOFF" ]] || die "phase-2 seed did not produce $ASSERTED_HANDOFF"

# ------------------------------------------------- 4. broadcast stack (bound to the seed's portal)
# OperationExecutor + exit WithdrawalSubsidyManager (bound to the seed portal) on L1 + a fresh
# SIPABroadcaster on v5. The exit encodes its refund as a Pool.processWithdrawals L1 operation
# naming this manager; the v5 relayer executes it through the OperationExecutor.
BROADCAST_STACK="$STATE_DIR/broadcast-stack.json"
if [[ -f "$BROADCAST_STACK" && "${FORCE_SEED:-0}" != "1" ]]; then
  log "broadcast stack exists, skipping deploy"
else
  SEED_PORTAL="$(jq -r '.tokenPortal' "$ASSERTED_HANDOFF")"
  SEED_TOKEN="$(jq -r '.testToken' "$ASSERTED_HANDOFF")"
  log "phase-2b deploy: broadcast stack bound to seed portal $SEED_PORTAL"
  (cd "$SDK_DIR" &&
    MIGRATION_DEPLOY_BROADCAST_STACK=1 \
    MIGRATION_EXISTING_PORTAL="$SEED_PORTAL" \
    MIGRATION_EXISTING_TOKEN="$SEED_TOKEN" \
    MIGRATION_BROADCAST_MANIFEST="$BROADCAST_STACK" \
    AZTEC_NODE_URL="http://localhost:8081" \
    npx vitest run test/migration/deployBroadcastStack.test.ts)
fi
jq -e '.exitSubsidyManager' "$BROADCAST_STACK" >/dev/null || die "broadcast stack deploy incomplete"
EXIT_SUBSIDY_MANAGER="$(jq -r '.exitSubsidyManager' "$BROADCAST_STACK")"

# ------------------------------------------------- 4b. realm seam guard (chain-free, always runs)
# Boots the REAL frozen-realm runtime against fake boundaries and asserts host-enumerated deposit
# candidates become deposit units. The chain legs below drive MigrationService directly, so they
# cannot see the realm ignoring its candidates — the shape that once shipped a silent value loss.
log "realm seam guard: deposit candidates become deposit units"
(cd "$V4_TESTS" && npx vitest run v4-exit-deposit-units.test.ts)

# ---------------------------------------------------------------- 5. cutover
log "governance cutover (make upgrade; idempotent)"
make -C "$HARNESS_DIR" upgrade

# ---------------------------------------------------------------- 6. phase 2: exit from demoted v4
# The exit runs against the v4 snapshot (its own npm install — two Aztec versions
# can't share one node_modules, so the v4 side stays isolated under generations/v4).
# Skip only when EVERY leg's marker is present — the grand total alone can't tell an all-legs run
# from an older one that predates dave/erin, so gate on the per-leg markers v4-exit.test.ts writes.
# A new leg adds its own marker here and auto-invalidates handoffs that lack it.
if jq -e '.exitedAmount and .daveExitedAmount and .erinExitedAmount and (.exitL1Operations | length > 0)' "$ASSERTED_HANDOFF" >/dev/null 2>&1; then
  log "exit already recorded (all legs), skipping frozen-notes escape"
else
  log "phase-2 exit: freeze v4 portal + frozen-notes escape to L1 (snapshot @ :8080)"
  (cd "$V4_TESTS" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_EXIT=1 \
    MIGRATION_EXIT_SUBSIDY_MANAGER="$EXIT_SUBSIDY_MANAGER" \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
    npx vitest run v4-exit.test.ts)
fi
jq -e '.exitedAmount and .daveExitedAmount and .erinExitedAmount' "$ASSERTED_HANDOFF" >/dev/null ||
  die "exit did not record all per-leg markers (exitedAmount/daveExitedAmount/erinExitedAmount)"
jq -e '.exitL1Operations | length > 0' "$ASSERTED_HANDOFF" >/dev/null ||
  die "exit did not emit L1 operations"

# ------------------------------------------------- 7. broadcast + relayer execution (the channel)
# Synthesize the relayer manifest from the deployed stack, start the relayer in l1-operations mode,
# then broadcast the emitted operations on v5 and assert the ERC20 lands via the relayer.
#
# Skip once the phase's own handoff marker is present: the operations carry spent nullifiers, so a
# second broadcast executes nothing and the spec's "nothing has moved yet" opener would fail against
# the funds the first run landed. The recipient's balance is not usable evidence — the reclaim phase
# deposits it into the v5 portal and drains the recipient back to zero.
if jq -e '.broadcastExecutedAt' "$ASSERTED_HANDOFF" >/dev/null 2>&1; then
  log "broadcast already executed, skipping phase-2b"
else
REGISTRY="$(jq -r '.registry // empty' "$BROADCAST_STACK")"
[[ -n "$REGISTRY" && "$REGISTRY" != "null" ]] || REGISTRY="$(jq -r '.registry' "$HARNESS_DIR/state/addresses.json")"
MANIFEST="$STATE_DIR/relayer-manifest.json"
BC="$(jq -r '.l2SipaBroadcaster' "$BROADCAST_STACK")"
jq -n \
  --arg reg "$REGISTRY" \
  --arg portal "$(jq -r '.v4Portal' "$BROADCAST_STACK")" \
  --arg pool "$(jq -r '.v4Pool' "$BROADCAST_STACK")" \
  --arg exec "$(jq -r '.operationExecutor' "$BROADCAST_STACK")" \
  --arg bc "$BC" \
  --arg sm "$EXIT_SUBSIDY_MANAGER" \
  --arg rv "$(jq -r '.v5RollupVersion' "$BROADCAST_STACK")" \
  '{schemaVersion:"3",shared:{accountRegistry:$reg},versions:{v5:{current:{portal:$portal,pool:$pool,depositSubsidyManager:$sm,l2Token:"0x0101010101010101010101010101010101010101010101010101010101010101",l2SipaBroadcaster:$bc,operationExecutor:$exec,enclaveUrl:"http://localhost:5071/rpc",rollupVersion:$rv}}}}' \
  >"$MANIFEST"

log "phase-2b: start relayer (l1-operations)"
# Build the runtime copy through run.sh so its vendor-sha stamp guard runs: launching the binary
# directly would silently use a runtime built from an older pin, and `l1-operations` is a mode only
# newer pins know ("invalid relayer mode"). No-op when the stamp already matches vendor/oxide.
"$REPO_ROOT/packages/backend/oxide-relayer/run.sh" --build-only
RELAYER_BIN="$REPO_ROOT/packages/backend/oxide-relayer/runtime/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js"
L1_PRIVATE_KEY=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6 \
  node "$RELAYER_BIN" run --env-registry "$MANIFEST" --version v5 \
  --l1-rpc http://localhost:8545 --aztec-node http://localhost:8081 \
  --modes l1-operations --signer env --private-key-env L1_PRIVATE_KEY \
  --allow-unprofitable true --sqlite-path "$STATE_DIR/relayer.sqlite3" >"$STATE_DIR/relayer.log" 2>&1 &
RELAYER_PID=$!
trap 'kill "$RELAYER_PID" 2>/dev/null || true' EXIT

log "phase-2b: broadcast the exit operations + assert landing (:8081)"
(cd "$SDK_DIR" &&
  AZTEC_NODE_URL="http://localhost:8081" \
  MIGRATION_BROADCAST=1 \
  MIGRATION_SIPA_BROADCASTER="$BC" \
  MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
  MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
  npx vitest run test/migration/broadcastExit.test.ts)
kill "$RELAYER_PID" 2>/dev/null || true
trap - EXIT
log "done — exit emitted an L1 operation, relayer executed it, ERC20 landed on the recipient"
fi

# ---------------------------------------------------------------- 8. v5 suite + reclaim
# Runs AFTER the broadcast: the note legs reach L1 only once the relayer executes their operations,
# and the reclaim deposits the grand total (notes + deposit refunds) back onto v5.
log "running v5 migration suite + reclaim (:8081)"
(cd "$SDK_DIR" &&
  AZTEC_NODE_URL="http://localhost:8081" \
  MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
  MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
  npx vitest run test/migration/migration.test.ts test/migration/reclaim.test.ts)

log "done — key continuity + exit-and-reclaim verified: v4 balance lives on v5"
