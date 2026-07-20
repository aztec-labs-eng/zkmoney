#!/usr/bin/env bash
# v4 → v5 alpha-account migration e2e, end to end:
#
#   1. bring up the dual-rollup harness (vendor/oxide/migration/harness): one anvil L1,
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
cp "$SDK_DIR/src/services/MigrationService.ts" "$V/services/"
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
python3 - "$V" <<'PY'
import re, os, sys
for root, _, files in os.walk(sys.argv[1]):
    for f in files:
        if not f.endswith(".ts"): continue
        p = os.path.join(root, f); s = open(p).read()
        s = re.sub(r'from "(\.\./)+src/utils/helper\.js"', 'from "@obsidion/sdk-impl-v4/utils/helper.js"', s)
        s = re.sub(r'from "(\.\./)+src/obsidion/ObsidionWalletTest\.js"', 'from "@obsidion/sdk-impl-v4/test"', s)
        s = re.sub(r'from "(\.\./)+src/obsidion/ObsidionWalletBackend\.js"', 'from "@obsidion/sdk-impl-v4/backend"', s)
        s = re.sub(r'from "(\.\./)+src/[^"]*"', 'from "@obsidion/sdk-impl-v4"', s)
        open(p, "w").write(s)
PY

# ---------------------------------------------------------------- 3. asserted seed on v4
# AssertedToken (the constrained-delivery token) is the ONLY substrate in this suite.
ASSERTED_HANDOFF="$STATE_DIR/asserted-handoff.json"
PXE_DIR="$SNAP/pxe-migration-asserted"
mkdir -p "$STATE_DIR"

if [[ -f "$ASSERTED_HANDOFF" && "${FORCE_SEED:-0}" != "1" ]]; then
  log "asserted handoff exists, skipping phase-2 seed"
else
  log "phase-2 seed: portal-backed AssertedToken balance on v4 (snapshot @ :8080)"
  (cd "$V4_TESTS" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_ASSERTED_SEED=1 \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    MIGRATION_PXE_DIR="$PXE_DIR" \
    npx vitest run v4-asserted-seed.test.ts)
fi
[[ -f "$ASSERTED_HANDOFF" ]] || die "phase-2 seed did not produce $ASSERTED_HANDOFF"

# ---------------------------------------------------------------- 5. cutover
log "governance cutover (make upgrade; idempotent)"
make -C "$HARNESS_DIR" upgrade

# ---------------------------------------------------------------- 6. phase 2: exit from demoted v4
# The exit runs against the v4 snapshot (its own npm install — two Aztec versions
# can't share one node_modules, so the v4 side stays isolated under generations/v4).
if jq -e '.exitedAmount' "$ASSERTED_HANDOFF" >/dev/null 2>&1; then
  log "exit already recorded, skipping frozen-notes escape"
else
  log "phase-2 exit: freeze v4 portal + frozen-notes escape to L1 (snapshot @ :8080)"
  # The Pool rejects a zero subsidy manager and checks its portal binding, so the emit needs one
  # even though --allow-unprofitable makes the payout itself moot locally. The harness manifest
  # publishes only the deposit-flow manager; override when a dedicated exit one is deployed.
  EXIT_SUBSIDY_MANAGER="${MIGRATION_EXIT_SUBSIDY_MANAGER:-$(jq -r '
    .exitSubsidyManager // .subsidyManager // empty
  ' "$HARNESS_DIR/state/addresses.json" 2>/dev/null)}"
  [[ -n "$EXIT_SUBSIDY_MANAGER" ]] ||
    die "no exit SubsidyManager in $HARNESS_DIR/state/addresses.json — set MIGRATION_EXIT_SUBSIDY_MANAGER"
  (cd "$V4_TESTS" &&
    AZTEC_NODE_URL="http://localhost:8080" \
    MIGRATION_EXIT=1 \
    MIGRATION_EXIT_SUBSIDY_MANAGER="$EXIT_SUBSIDY_MANAGER" \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    npx vitest run v4-exit.test.ts)
fi
jq -e '.exitedAmount' "$ASSERTED_HANDOFF" >/dev/null || die "exit did not record exitedAmount"
jq -e '.exitL1Operations | length > 0' "$ASSERTED_HANDOFF" >/dev/null ||
  die "exit recorded no L1 operations — the v4 phase must emit, not submit"

# ------------------------------------------------- 6b. phase 2b: broadcast + relayer execution
# The v4 phase only proves and encodes; nothing has moved on L1 yet. Broadcast the operations on
# the canonical rollup and let the relayer execute them, which is the channel this suite exists to
# prove. `l1-operations` is off by default, so it is requested explicitly here.
#
# Set MIGRATION_SKIP_BROADCAST=1 for the negative case: the broadcast still succeeds, nothing
# executes, and a record would rest in awaitingExecution rather than reporting done. Keeping that
# visible is the point — a harness that always ran a relayer could not tell the two apart.
if [[ "${MIGRATION_SKIP_BROADCAST:-}" == "1" ]]; then
  log "phase-2b: SKIPPING broadcast (negative case — nothing should execute)"
else
  log "phase-2b: broadcast the exit operations on v5 (:8081) + relayer executes on L1"
  SIPA_BROADCASTER="${MIGRATION_SIPA_BROADCASTER:-$(jq -r '.l2SipaBroadcaster // .sipaBroadcaster // empty' "$HARNESS_DIR/state/addresses.json" 2>/dev/null)}"
  [[ -n "$SIPA_BROADCASTER" ]] ||
    die "no SIPABroadcaster in $HARNESS_DIR/state/addresses.json — set MIGRATION_SIPA_BROADCASTER"
  OXIDE_RELAYER_MODES="deposits,l1-operations" \
    "$REPO_ROOT/packages/backend/oxide-relayer/run.sh" &
  RELAYER_PID=$!
  trap 'kill "$RELAYER_PID" 2>/dev/null || true' EXIT
  (cd "$SDK_DIR" &&
    AZTEC_NODE_URL="http://localhost:8081" \
    MIGRATION_BROADCAST=1 \
    MIGRATION_SIPA_BROADCASTER="$SIPA_BROADCASTER" \
    MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
    MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
    npx vitest run test/migration/broadcastExit.test.ts)
  kill "$RELAYER_PID" 2>/dev/null || true
  trap - EXIT
fi

# ---------------------------------------------------------------- 7. v5 suite + reclaim
log "running v5 migration suite + reclaim (:8081)"
(cd "$SDK_DIR" &&
  AZTEC_NODE_URL="http://localhost:8081" \
  MIGRATION_ASSERTED_HANDOFF="$ASSERTED_HANDOFF" \
  MIGRATION_HARNESS_DIR="$HARNESS_DIR" \
  npx vitest run test/migration/migration.test.ts test/migration/reclaim.test.ts)

log "done — key continuity + exit-and-reclaim verified: v4 balance lives on v5"
