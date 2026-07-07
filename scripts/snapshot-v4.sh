#!/usr/bin/env bash
# Cut the frozen v4 JS stack into packages/mobile/generations/v4/.
#
# The release branch is self-contained: the shipped binary and the in-repo v4
# tests consume a committed snapshot of the v4 (alpha-pinned) workspace, so no
# sibling worktree is needed at build or test time. This script is the ONLY
# place a worktree appears — the snapshot factory. It:
#
#   1. prepares a v4-pinned worktree (branch $V4_REF) with its own deps + the
#      alpha-pinned vendor/oxide submodule, and builds it (Noir contracts, sdk
#      chain, l1-bridge forge artifacts, the four refund circuits, the seven
#      @oxide yarn packages)
#   2. copies the built dists into generations/v4/ in the layout the Metro
#      resolver and npm `file:` install consume (KTD2): flat @obsidion dirs,
#      vendor-relative @oxide dirs, circuit JSONs at their noir-projects paths
#   3. vendors the syncContractNotes PXE patch + wires patch-package postinstall
#   4. stamps provenance (SNAPSHOT.json) and runs the import-closure check
#
# Re-running against the same source commit is a no-op diff. Re-cut on demand
# when alpha changes matter (there is no CI freshness gate).
#
# Env overrides:
#   V4_TREE   path to the v4 worktree   (default: <repo>/../obsidion-wallet-migration-v4)
#   V4_REF    git ref for the v4 tree   (default: alpha)
#
# Prereqs: the v4 aztec-up toolchain (aztec-up install <v4 pin>), forge, jq,
# node/npm, and the alpha-pinned vendor/oxide commit present in the local
# <repo>/vendor/oxide object DB (SSH to the private oxide remote is denied).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
V4_REF="${V4_REF:-alpha}"
V4_TREE="${V4_TREE:-$REPO_ROOT/../obsidion-wallet-migration-v4}"
SNAP="$REPO_ROOT/packages/mobile/generations/v4"

log() { printf '\033[1;35m[snapshot-v4]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[snapshot-v4] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

aztec_ver() { grep -m1 '"@aztec/aztec.js"' "$1" | sed -E 's/.*: *"v?([^"]+)".*/\1/'; }

# The @obsidion packages vendored flat, and the @oxide closure the v4 sdk + the
# v4 tests need (transitive: refund-proof + noir-contracts.js come via
# oxide-client; tee-enclave + resolver-lib via the test helpers / l1-bridge).
OBSIDION_PKGS=(sdk contracts core l1-bridge proving-progress)
OXIDE_PKGS=(oxide-client oxide-lib l1-contracts noir-contracts.js refund-proof tee-enclave resolver-lib)
CIRCUITS=(frozen_notes_refund frozen_deposit_refund unprocessed_deposit_refund frozen_notes_escape_door)

# ---------------------------------------------------------------- 1. v4 worktree
# (prep lifted from packages/sdk/test/migration/run-migration-tests.sh — the
# proven sequence; the single consumer once the runner drops it in U5.)
if [[ ! -d "$V4_TREE" ]]; then
  log "creating v4 worktree at $V4_TREE (ref $V4_REF)"
  git -C "$REPO_ROOT" worktree add "$V4_TREE" "$V4_REF"
fi
V4_VER="$(aztec_ver "$V4_TREE/packages/sdk/package.json")"
[[ -n "$V4_VER" ]] || die "could not read v4 @aztec/aztec.js pin from the worktree"
AZTEC_BIN="$HOME/.aztec/versions/$V4_VER/bin"
[[ -d "$AZTEC_BIN" ]] || die "v4 toolchain missing — run: aztec-up install $V4_VER"
log "v4 tree pins Aztec $V4_VER"

if [[ ! -f "$V4_TREE/vendor/oxide/bootstrap.sh" && -f "$V4_TREE/.gitmodules" ]]; then
  log "initializing vendor/oxide submodule in v4 tree (from local clone)"
  git -C "$V4_TREE" -c protocol.file.allow=always \
    -c submodule.vendor/oxide.url="$REPO_ROOT/vendor/oxide" \
    submodule update --init vendor/oxide ||
    die "vendor/oxide init failed — the alpha-pinned oxide commit must exist in $REPO_ROOT/vendor/oxide"
fi

if [[ ! -d "$V4_TREE/node_modules" ]]; then
  log "pnpm install in v4 tree"
  (cd "$V4_TREE" && pnpm install)
fi

# syncContractNotes PXE patch — the exit's escrow-note read needs it. Re-apply
# from this tree's canonical patch (idempotent; skipped once present).
V4_PXE_PATCH="$REPO_ROOT/patches/@aztec__pxe@4.3.0.patch"
if [[ -f "$V4_PXE_PATCH" ]] &&
  ! grep -rqs "syncContractNotes" "$V4_TREE"/node_modules/.pnpm/@aztec+pxe@*/node_modules/@aztec/pxe/dest/pxe.js; then
  log "applying syncContractNotes PXE patch in v4 tree"
  mkdir -p "$V4_TREE/patches"
  cp "$V4_PXE_PATCH" "$V4_TREE/patches/@aztec__pxe@4.3.0.patch"
  (cd "$V4_TREE" && pnpm install --no-frozen-lockfile)
fi

# ---------------------------------------------------------------- 2. build v4
# NOTE ON ORDER: the Noir contract compile + codegen (build-contracts) and the
# sdk-chain tsc build run LATER, AFTER the oxide bootstrap — the oxide-sourced
# contracts (asserted_token_contract, sipa_broadcaster_contract) codegen from
# vendor/oxide/noir-projects, so their fresh noir must exist first. Doing
# build-contracts here (pre-bootstrap) is what vendored stale artifacts (e.g. the
# AssertedToken claim-vs-store_unclaimed_deposit surface, drifted paylink class
# IDs). Only the forge build (independent of oxide) runs here.

# Fresh forge build (wipe out/ first) — l1-bridge/dist/deploy.js reads the mock
# ERC20 artifact from out/MockERC20.sol/MockERC20.json at runtime (the seed's
# portal setup). A stale out/ can key it under a deleted test source
# (out/StealthDeposit.t.sol/) that no longer matches, so rebuild clean.
log "forge build in v4 l1-bridge (fresh)"
(cd "$V4_TREE/packages/l1-bridge" && rm -rf out && PATH="$HOME/.foundry/bin:$PATH" forge build) ||
  die "v4 l1-bridge forge build failed"
[[ -f "$V4_TREE/packages/l1-bridge/out/MockERC20.sol/MockERC20.json" ]] ||
  die "forge build did not produce out/MockERC20.sol/MockERC20.json (the seed needs it)"

# The four refund circuits (proof-generation inputs, gitignored upstream).
# Direct aztec-nargo: bootstrap.sh needs a yarn-layout aztec CLI this pnpm tree lacks.
for proj in "${CIRCUITS[@]}"; do
  cj="$V4_TREE/vendor/oxide/noir-projects/$proj/target/$proj.json"
  if ! jq -e '.bytecode' "$cj" >/dev/null 2>&1; then
    log "compiling circuit $proj (aztec-nargo $V4_VER)"
    (cd "$V4_TREE/vendor/oxide/noir-projects/$proj" &&
      "$AZTEC_BIN/aztec-nargo" compile --silence-warnings --package "$proj")
    jq -e '.bytecode' "$cj" >/dev/null || die "circuit $proj compiled but produced no bytecode"
  fi
done

# The @oxide packages build via oxide's OWN top-level bootstrap — do not
# hand-roll per-package `yarn build`. The oxide packages have codegen
# prerequisites that only the bootstrap satisfies in the right order: l1-contracts
# needs `gen_abis.mjs` fed by forge-compiled Solidity, noir-contracts.js needs the
# noir contract artifacts, oxide-lib emits `oxide_constants.gen.js`, and
# refund-proof imports the compiled circuit JSONs. A bare `rm -rf dest && tsc`
# per package builds against stale/absent generated inputs (observed: TS2307 on
# ./abis/*.js, TS2339 on portal methods when the committed abis lag the pinned
# source). `bootstrap.sh` runs forge + noir + codegen + the TS builds against the
# checked-out pin, so the generated inputs match.
#
# HEAVY: this is a full oxide build (forge compile of all L1 contracts + noir
# compile of ~12 projects + yarn TS builds). The minimal migration worktree does
# NOT come pre-bootstrapped — expect this to take real time on a cold tree.
OXIDE_DIR="$V4_TREE/vendor/oxide"
if [[ ! -d "$OXIDE_DIR/yarn-project/l1-contracts/dest" ]] ||
  ! ls "$OXIDE_DIR/yarn-project/l1-contracts/src/abis/"*.ts >/dev/null 2>&1; then
  log "running oxide bootstrap (forge + noir + codegen + TS builds; heavy)"
  (cd "$OXIDE_DIR" && ./bootstrap.sh) || die "oxide bootstrap.sh failed — the snapshot needs a fully bootstrapped oxide at this pin"
fi
# Circuits: the four refund circuits (above, via aztec-nargo) feed refund-proof.
# bootstrap re-compiles them under its own noir setup; harmless to have both.

# Full FRESH contract compile + codegen, now that oxide is bootstrapped. Ungated
# on purpose: a stale cached codegen silently vendors wrong ABIs / drifted class
# IDs (the @obsidion/core EXPECTED_*_CLASS_IDS pins are derived from these
# artifacts, so they must be current). ~10-20min — it is the factory, run once
# per cut. Covers both the @obsidion contracts and the oxide-sourced ones
# (asserted_token_contract, sipa_broadcaster_contract).
log "compiling v4 Noir contracts fresh (VERSION=$V4_VER; ~10-20min)"
(cd "$V4_TREE" && PATH="$AZTEC_BIN:$PATH" VERSION="$V4_VER" pnpm build-contracts) ||
  die "v4 build-contracts failed"

# Rebuild the @obsidion sdk chain fresh (core -> contracts -> l1-bridge -> sdk)
# against the fresh artifacts — never trust a pre-existing dist/ (a stale one
# carried imports the current source dropped, e.g. @oxide/tee-attestation after
# the #598 reconcile).
log "rebuilding v4 sdk chain fresh"
(cd "$V4_TREE/packages/sdk" && pnpm build) || die "v4 sdk chain build failed"

# ---------------------------------------------------------------- 3. copy dists
log "copying dists into $SNAP"
copy_pkg() { # copy_pkg <src-dir> <dest-dir> <build-out-subdir>
  local src="$1" dest="$2" out="$3"
  rm -rf "$dest"
  mkdir -p "$dest"
  cp -R "$src/$out" "$dest/$out"
  cp "$src/package.json" "$dest/package.json"
}

for p in "${OBSIDION_PKGS[@]}"; do
  copy_pkg "$V4_TREE/packages/$p" "$SNAP/$p" dist
done
# l1-bridge: its dist reads forge artifacts from out/ at runtime (loadMockERC20Artifact
# → out/MockERC20.sol/MockERC20.json), which tsc does not emit — carry out/ alongside dist/.
rm -rf "$SNAP/l1-bridge/out"
cp -R "$V4_TREE/packages/l1-bridge/out" "$SNAP/l1-bridge/out"
# contracts: tsc does not emit the artifact JSONs (imported via `with {type:json}`)
# into dist/, so carry src/artifacts/target/ alongside for the runtime imports.
cp -R "$V4_TREE/packages/contracts/src/artifacts" "$SNAP/contracts/src-artifacts-tmp" 2>/dev/null || true
mkdir -p "$SNAP/contracts/src"
rm -rf "$SNAP/contracts/src/artifacts"
[[ -d "$SNAP/contracts/src-artifacts-tmp" ]] && mv "$SNAP/contracts/src-artifacts-tmp" "$SNAP/contracts/src/artifacts"

# Rename the vendored sdk so sdk-mobile-v4's `link:` target resolves (KTD4);
# only the package's own name changes — internal @obsidion/* dep names stay.
# Also widen the export map with ./utils/helper: the in-repo v4 tests (and the
# v5-shared helpers they vendor) import getBlockBaseMaxFees/sendEmptyTxs from
# src/utils/helper, which the stock export map (. / ./test / ./backend) does not
# expose. Adding the built subpath keeps those imports resolvable without
# touching alpha source. (ObsidionWalletTest is already reachable via ./test.)
node -e '
  const fs = require("fs");
  const f = process.argv[1] + "/sdk/package.json";
  const p = require(f);
  p.name = "@obsidion/sdk-impl-v4";
  p.exports = p.exports || {};
  if (fs.existsSync(process.argv[1] + "/sdk/dist/utils/helper.js")) {
    // Key carries the .js extension to match the source import specifier
    // (`from ".../utils/helper.js"`); Node exports matching is exact.
    p.exports["./utils/helper.js"] = {
      import: "./dist/utils/helper.js",
      require: "./dist/utils/helper.js",
    };
  }
  fs.writeFileSync(f, JSON.stringify(p, null, 2) + "\n");
' "$SNAP"

# @oxide packages keep oxide's internal layout (refund-proof/dest imports circuit
# JSONs via ../../../../noir-projects/.../target/*.json relative paths — KTD2).
# A package whose build was skipped (noir-contracts.js without the noir bootstrap)
# has no dest/ — skip its copy; the closure check reports if a consumer needs it.
for p in "${OXIDE_PKGS[@]}"; do
  if [[ ! -d "$V4_TREE/vendor/oxide/yarn-project/$p/dest" ]]; then
    log "SKIP copy @oxide/$p — no dest/ (build was skipped)"
    continue
  fi
  copy_pkg "$V4_TREE/vendor/oxide/yarn-project/$p" "$SNAP/oxide/yarn-project/$p" dest
done
for proj in "${CIRCUITS[@]}"; do
  d="$SNAP/oxide/noir-projects/$proj/target"
  mkdir -p "$d"
  cp "$V4_TREE/vendor/oxide/noir-projects/$proj/target/$proj.json" "$d/$proj.json"
done

# Normalize vendored package.json for an npm dist install: (1) drop
# devDependencies entirely — a built dist snapshot never needs them, and
# internal workspace devDeps (e.g. @obsidion/fees-service) are unpublished, so a
# `*` range would 404 against the registry; (2) rewrite runtime workspace:
# specifiers (dependencies/peerDependencies/optionalDependencies) to `*` — npm
# rejects the workspace: protocol, and the root manifest file:-links every
# snapshot package into node_modules so `*` resolves to the hoisted sibling.
# Published @aztec/* versions are left untouched.
log "normalizing vendored package.json (drop devDeps, workspace: -> *)"
node -e '
  const fs = require("fs"), path = require("path");
  const roots = process.argv.slice(1);
  const fix = (p) => {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    delete j.devDependencies;
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      const d = j[field]; if (!d) continue;
      for (const k of Object.keys(d)) {
        if (typeof d[k] === "string" && d[k].startsWith("workspace:")) d[k] = "*";
      }
    }
    fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
  };
  for (const r of roots) {
    if (fs.existsSync(path.join(r, "package.json"))) fix(path.join(r, "package.json"));
  }
' "$SNAP/sdk" "$SNAP/contracts" "$SNAP/core" "$SNAP/l1-bridge" "$SNAP/proving-progress" \
  "$SNAP"/oxide/yarn-project/*

# Vendor the repo's canonical (pnpm-format) PXE patch. npm has no patch
# mechanism and patch-package rejects pnpm-format patches, so the committed
# scripts/apply-pxe-patch.mjs applies this git diff directly (`patch -p1`) from
# the root manifest's postinstall on every install. Keep the pnpm filename the
# apply script expects.
mkdir -p "$SNAP/patches"
cp "$V4_PXE_PATCH" "$SNAP/patches/@aztec__pxe@4.3.0.patch"
rm -f "$SNAP/patches/@aztec+pxe+4.3.0.patch"

# Drop tsc .bak leftovers.
find "$SNAP" -name '*.bak' -type f -delete

# ---------------------------------------------------------------- 4. provenance
ALPHA_SHA="$(git -C "$V4_TREE" rev-parse HEAD)"
OXIDE_SHA="$(git -C "$V4_TREE/vendor/oxide" rev-parse HEAD)"
cat >"$SNAP/SNAPSHOT.json" <<EOF
{
  "sourceRef": "$V4_REF",
  "sourceCommit": "$ALPHA_SHA",
  "oxideCommit": "$OXIDE_SHA",
  "aztecVersion": "$V4_VER"
}
EOF
log "provenance: alpha $ALPHA_SHA / oxide $OXIDE_SHA / aztec $V4_VER"

# ---------------------------------------------------------------- 5. closure check
log "import-closure check (temp npm install + import each entry)"
(cd "$SNAP" && npm install >/dev/null)
# Resolve bare specifiers from inside the install (cwd = $SNAP) so node walks
# node_modules + package.json exports — matching how the v4 consumers import,
# and how a real @obsidion/sdk-impl-v4 dir-with-exports must resolve.
(cd "$SNAP" && node --input-type=module -e '
  // @obsidion/core exposes only ./types and ./constants (no root export), so
  // probe a real subpath. The @oxide entries are the subpaths the v4 consumers
  // actually import (never the bare package, which would pull sipa.js).
  const entries = [
    "@obsidion/sdk-impl-v4", "@obsidion/contracts", "@obsidion/core/constants",
    "@oxide/tee-enclave/signer.js", "@oxide/oxide-client/spend_metadata.js",
    "@oxide/refund-proof/index.js",
  ];
  for (const e of entries) { await import(e); }
  // Verify the syncContractNotes PXE patch landed. @aztec/pxe is exports-only
  // (no require.resolve main), so walk its installed dest/ on disk directly.
  const fs = await import("node:fs"), path = await import("node:path");
  const pxeDest = path.join(process.cwd(), "node_modules/@aztec/pxe/dest");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const hit = fs.existsSync(pxeDest) && walk(pxeDest).some((f) =>
    f.endsWith(".js") && fs.readFileSync(f, "utf8").includes("syncContractNotes"));
  if (!hit) throw new Error("installed @aztec/pxe is missing syncContractNotes — postinstall patch did not apply");
  console.log("import-closure OK");
') || die "import-closure check failed"

log "done — snapshot cut into $SNAP. Review the diff and commit."
