#!/usr/bin/env bash
# Wipe build artifacts and rebuild the monorepo from scratch.
#
# Default: deletes build outputs only (dist/, *.tsbuildinfo, contract artifacts,
# Forge out/cache, mobile native/build/, Pods, Metro/Expo caches) and rebuilds.
# Preserves: node_modules, lockfiles, .env, CRS files, DB volumes, git state.
#
# Use --help to see opt-in flags for heavier resets.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
START_TIME=$(date +%s)

# ── Defaults ─────────────────────────────────────────────────────────────────
RESET_DEPS=0
RESET_CRS=0
RESET_DB=0
RESET_XCODE=0
SKIP_NATIVE=0
SKIP_PODS=0
ASSUME_YES=0

usage() {
  cat <<'EOF'
Usage: scripts/nuke-and-rebuild.sh [flags]

Default (no flags): wipe build artifacts and rebuild. Preserves deps, lockfiles,
.env, CRS files, DB volumes, and git state.

Flags:
  --reset-deps    Also wipe all node_modules + pnpm-lock.yaml; reinstall.
  --reset-crs     Also delete bn254.local + grumpkin.local; re-run pnpm build:crs.
  --reset-db      docker compose down -v on backend DB stacks (DESTROYS DB DATA).
  --reset-xcode   Also nuke ~/Library/Developer/Xcode/DerivedData/wallet_mobile-*
  --skip-native   Skip the long bb-rn / acvm_rn_js / noirc_abi_rn rebuild.
  --skip-pods     Skip pod install.
  -y, --yes       Skip confirmation prompt.
  -h, --help      Show this help.

Common recipes:
  Stale artifact bug, fastest path:
    scripts/nuke-and-rebuild.sh --reset-xcode

  True from-scratch (slow, ~20 min):
    scripts/nuke-and-rebuild.sh --reset-deps --reset-xcode

  Quick TS-only refresh:
    scripts/nuke-and-rebuild.sh --skip-native --skip-pods
EOF
}

# ── Parse flags ──────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --reset-deps)  RESET_DEPS=1 ;;
    --reset-crs)   RESET_CRS=1 ;;
    --reset-db)    RESET_DB=1 ;;
    --reset-xcode) RESET_XCODE=1 ;;
    --skip-native) SKIP_NATIVE=1 ;;
    --skip-pods)   SKIP_PODS=1 ;;
    -y|--yes)      ASSUME_YES=1 ;;
    -h|--help)     usage; exit 0 ;;
    *) echo "Unknown flag: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

# ── Helpers ──────────────────────────────────────────────────────────────────
c_blue=$'\033[1;34m'; c_green=$'\033[1;32m'; c_yellow=$'\033[1;33m'
c_red=$'\033[1;31m'; c_dim=$'\033[2m'; c_reset=$'\033[0m'

step() { printf '\n%s▶%s %s\n' "$c_green" "$c_reset" "$*"; }
log()  { printf '%s==>%s %s\n' "$c_blue" "$c_reset" "$*"; }
warn() { printf '%s[warn]%s %s\n' "$c_yellow" "$c_reset" "$*"; }
fail() { printf '%s[fail]%s %s\n' "$c_red" "$c_reset" "$*" >&2; exit 1; }

rel() { printf '%s' "${1#"$REPO_ROOT/"}"; }

rm_path() {
  for p in "$@"; do
    if [[ -e "$p" || -L "$p" ]]; then
      rm -rf "$p"
      printf '   %sremoved%s %s\n' "$c_dim" "$c_reset" "$(rel "$p")"
    fi
  done
}

run_in() {
  local dir="$1"; shift
  log "(${c_dim}$(rel "$dir")${c_reset}) $*"
  (cd "$dir" && "$@")
}

# Warn if a workspace's node_modules looks staler than its lockfile. pnpm
# rewrites node_modules/.modules.yaml on every install, so a lockfile newer
# than that marker means deps drifted (e.g. after a branch switch that changed
# versions) and a plain build will fail three steps later with confusing
# version-mismatch errors. Heuristic + non-fatal: we preserve deps by default
# and just point at the fix.
warn_if_deps_stale() {
  local dir="$1" label="$2"
  local lock="$dir/pnpm-lock.yaml" marker="$dir/node_modules/.modules.yaml"
  if [[ -f "$lock" && -f "$marker" && "$lock" -nt "$marker" ]]; then
    warn "$label: pnpm-lock.yaml is newer than installed node_modules — deps may be stale."
    warn "  → run 'pnpm install' in $(rel "$dir"), or re-run with --reset-deps."
  fi
}

# ── Pre-flight ───────────────────────────────────────────────────────────────
[[ -f "$REPO_ROOT/CLAUDE.md" && -d "$REPO_ROOT/packages/mobile" ]] \
  || fail "Expected to find CLAUDE.md and packages/mobile/ — is REPO_ROOT correct? ($REPO_ROOT)"
command -v pnpm >/dev/null || fail "pnpm not found in PATH"

# Ensure the vendored oxide submodule is checked out. The @oxide/* workspace
# packages (oxide-lib, tee-attestation, tee-enclave, l1-contracts, oxide-client,
# escape-door-proof) live in vendor/oxide and are real workspace:* deps of sdk /
# l1-bridge / bridge-relayer. The root `prepare` hook would init the submodule on
# `pnpm install` — but install resolves the workspace BEFORE prepare runs, so a
# never-initialized submodule makes install die with
# ERR_PNPM_WORKSPACE_PKG_NOT_FOUND before prepare can help. Bootstrap it here,
# before the wipe, so the install in step 2 resolves cleanly.
if git -C "$REPO_ROOT" submodule status vendor/oxide 2>/dev/null | grep -q '^-'; then
  step "Pre-flight: initializing vendor/oxide submodule (uninitialized)"
  run_in "$REPO_ROOT" git submodule update --init --recursive vendor/oxide \
    || fail "Failed to init vendor/oxide submodule — check access to github.com/aztec-labs-eng/oxide.git"
else
  log "vendor/oxide submodule: already initialized"
fi

# The vendored oxide l1-contracts build (l1-bridge prebuild → build-oxide-tee.mjs)
# runs `yarn install`, and that project pins yarn@4.5.2 via corepack. yarn is not
# a dependency we install, so make sure the corepack-managed shim exists.
if ! command -v yarn >/dev/null 2>&1; then
  if command -v corepack >/dev/null 2>&1; then
    step "Pre-flight: enabling corepack (provides yarn shim for vendored oxide build)"
    corepack enable 2>/dev/null || warn "corepack enable failed — run it manually if the l1-bridge prebuild fails"
  else
    warn "yarn not found and corepack unavailable — the l1-bridge prebuild (build-oxide-tee.mjs) will fail."
    warn "  → use Node ≥ 16.10 (ships corepack) and run 'corepack enable', or 'npm i -g yarn@4.5.2'."
  fi
fi

# ── Plan summary ─────────────────────────────────────────────────────────────
step "Plan"
log "Repo:        $REPO_ROOT"
log "Will wipe:   dist/, *.tsbuildinfo, contracts artifacts, Forge out/cache, native/build/, Pods, Metro/Expo caches"
log "Will keep:   node_modules, lockfiles, .env, CRS files, DB volumes, git state"
[[ $RESET_DEPS -eq 1 ]]  && warn "--reset-deps:  will also wipe ALL node_modules + lockfiles and reinstall"
[[ $RESET_CRS -eq 1 ]]   && warn "--reset-crs:   will delete CRS files and re-download (slow)"
[[ $RESET_DB -eq 1 ]]    && warn "--reset-db:    will DESTROY local Postgres data (docker compose down -v)"
[[ $RESET_XCODE -eq 1 ]] && log  "--reset-xcode: will nuke wallet_mobile DerivedData"
[[ $SKIP_NATIVE -eq 1 ]] && log  "--skip-native: SKIPPING bb-rn / acvm_rn_js / noirc_abi_rn rebuild"
[[ $SKIP_PODS -eq 1 ]]   && log  "--skip-pods:   SKIPPING pod install"

if [[ $ASSUME_YES -eq 0 ]]; then
  printf '\nProceed? [y/N] '
  read -r answer
  [[ "$answer" =~ ^[yY]$ ]] || { echo "Aborted."; exit 0; }
fi

# ── 1. Wipe build artifacts ──────────────────────────────────────────────────
step "1/5  Wiping build artifacts"

# Root packages: dist/ + tsbuildinfo
for pkg in core contracts sdk front-core proving-progress l1-bridge web-bench; do
  rm_path "$REPO_ROOT/packages/$pkg/dist" \
          "$REPO_ROOT/packages/$pkg/tsconfig.tsbuildinfo"
done

# Backend services
for svc in "$REPO_ROOT/packages/backend/"*/; do
  [[ -d "$svc" ]] || continue
  rm_path "${svc%/}/dist" "${svc%/}/tsconfig.tsbuildinfo"
done

# Generated contract TS artifacts. NOTE: this dir contains tracked files —
# codegen overwrites the per-contract .ts files (Token.ts, Deposit.ts, ...) but
# does NOT generate index.ts (a hand-maintained barrel). Wipe the dir, then
# restore tracked files from HEAD so index.ts survives; codegen will rewrite the
# per-contract ones moments later in Phase 3.
rm_path "$REPO_ROOT/packages/contracts/src/artifacts"
if (cd "$REPO_ROOT" && git checkout HEAD -- packages/contracts/src/artifacts/ 2>/dev/null); then
  log "restored tracked files in packages/contracts/src/artifacts/ from HEAD"
else
  warn "could not restore packages/contracts/src/artifacts/ from git — TS build will fail if index.ts is missing"
fi

# NOTE: packages/contracts/circuits/{zkJWT,app_attest_chain}/target/ are sub-projects
# with their own Nargo.toml, not built by scripts/build_contracts.sh. We deliberately
# leave them alone — wiping would strand them with no rebuild path.

# Forge artifacts (regenerated below by `forge build` in packages/l1-bridge)
rm_path "$REPO_ROOT/packages/l1-bridge/out" \
        "$REPO_ROOT/packages/l1-bridge/cache"

# pxe-* runtime dirs (SDK + backend create these)
find "$REPO_ROOT/packages" -type d -name 'pxe-*' -prune -exec rm -rf {} + 2>/dev/null || true

# Mobile workspace: dist/dest + tsbuildinfo for every package
mobile_pkgs=(
  aztec/foundation aztec/bb-rn.js
  noir/acvm_rn_js  noir/noirc_abi_rn
  obsidion/aztec-react-native-prover
  obsidion/aztec-react-native-simulator
  obsidion/aztec-sqlite-store
  obsidion/react-native-keys
  obsidion/front-core-mobile
  obsidion/sdk-mobile
  obsidion/l1-bridge-mobile
)
for pkg in "${mobile_pkgs[@]}"; do
  rm_path "$REPO_ROOT/packages/mobile/$pkg/dist" \
          "$REPO_ROOT/packages/mobile/$pkg/dest" \
          "$REPO_ROOT/packages/mobile/$pkg/tsconfig.tsbuildinfo"
done

# Mobile native (Rust) build outputs
rm_path \
  "$REPO_ROOT/packages/mobile/aztec/bb-rn.js/native/build" \
  "$REPO_ROOT/packages/mobile/aztec/bb-rn.js/native/Frameworks" \
  "$REPO_ROOT/packages/mobile/noir/acvm_rn_js/native/build" \
  "$REPO_ROOT/packages/mobile/noir/acvm_rn_js/native/Frameworks" \
  "$REPO_ROOT/packages/mobile/noir/noirc_abi_rn/native/build" \
  "$REPO_ROOT/packages/mobile/noir/noirc_abi_rn/native/Frameworks"

# Wallet-mobile caches + native build dirs + Pods.
# Note: Podfile.lock is tracked in git — preserve it (consistent with our
# pnpm-lock.yaml policy) so pod install reproduces the team's pinned versions.
rm_path \
  "$REPO_ROOT/packages/mobile/wallet-mobile/dist" \
  "$REPO_ROOT/packages/mobile/wallet-mobile/.expo" \
  "$REPO_ROOT/packages/mobile/wallet-mobile/node_modules/.cache" \
  "$REPO_ROOT/packages/mobile/wallet-mobile/ios/build" \
  "$REPO_ROOT/packages/mobile/wallet-mobile/ios/Pods"

# Metro / RN tmp caches
shopt -s nullglob
for tmp in /tmp/metro-* /tmp/react-* /tmp/haste-map-*; do
  rm -rf "$tmp" 2>/dev/null || true
done
shopt -u nullglob

# Watchman (best effort)
if command -v watchman >/dev/null 2>&1; then
  watchman watch-del-all >/dev/null 2>&1 || true
  log "watchman state cleared"
fi

# ── 1b–1e. Optional resets ───────────────────────────────────────────────────
if [[ $RESET_DEPS -eq 1 ]]; then
  step "1b  Wiping node_modules + lockfiles"
  find "$REPO_ROOT/packages" -name node_modules -type d -prune -exec rm -rf {} + 2>/dev/null || true
  find "$REPO_ROOT/packages" -name pnpm-lock.yaml -type f -exec rm -f {} + 2>/dev/null || true
  rm_path "$REPO_ROOT/node_modules" "$REPO_ROOT/pnpm-lock.yaml"
fi

if [[ $RESET_CRS -eq 1 ]]; then
  step "1c  Wiping CRS files"
  rm_path \
    "$REPO_ROOT/packages/mobile/wallet-mobile/ios/bn254.local" \
    "$REPO_ROOT/packages/mobile/wallet-mobile/ios/grumpkin.local"
fi

if [[ $RESET_DB -eq 1 ]]; then
  step "1d  Tearing down backend DB stacks (docker compose down -v)"
  if command -v docker >/dev/null 2>&1; then
    for svc in email-registry ens-gateway; do
      dir="$REPO_ROOT/packages/backend/$svc"
      [[ -f "$dir/docker-compose.yml" ]] || continue
      (cd "$dir" && docker compose down -v 2>&1) || warn "  $svc: compose down failed (continuing)"
    done
  else
    warn "docker not in PATH — skipping docker volume wipe"
  fi

  # Wipe file-based paylink state (clean-db.sh's responsibility — covered here so
  # --reset-db is a complete state reset).
  rm_path \
    "$REPO_ROOT/packages/backend/paylinkStorage/data/sandbox" \
    "$REPO_ROOT/packages/backend/paylinkStorage/data/testnet"
fi

if [[ $RESET_XCODE -eq 1 ]]; then
  step "1e  Wiping Xcode DerivedData for wallet_mobile"
  shopt -s nullglob
  for dd in "$HOME/Library/Developer/Xcode/DerivedData/"wallet_mobile-*; do
    rm_path "$dd"
  done
  shopt -u nullglob
fi

# ── 2. Reinstall deps (only if --reset-deps) ─────────────────────────────────
if [[ $RESET_DEPS -eq 1 ]]; then
  step "2/5  Reinstalling dependencies"
  run_in "$REPO_ROOT" pnpm install
  run_in "$REPO_ROOT/packages/mobile" pnpm install
else
  step "2/5  Skipping pnpm install (deps preserved; pass --reset-deps to refresh)"
  warn_if_deps_stale "$REPO_ROOT" "root workspace"
  warn_if_deps_stale "$REPO_ROOT/packages/mobile" "mobile workspace"
fi

# ── 3. Root build chain ──────────────────────────────────────────────────────
# Order: Noir contracts → Forge contracts → TS backend chain.
# pnpm build:backend only typechecks TS; Noir and Forge compilation are separate
# entry points (build-contracts and l1-bridge:build:contracts respectively).
step "3/5  Compiling Noir contracts (pnpm build-contracts)"
run_in "$REPO_ROOT" pnpm build-contracts

step "3/5  Compiling L1 Solidity contracts (forge build)"
command -v forge >/dev/null 2>&1 \
  || fail "forge not found in PATH. Install Foundry: curl -L https://foundry.paradigm.xyz | bash && foundryup"
run_in "$REPO_ROOT/packages/l1-bridge" forge build

step "3/5  Building TS backend chain (pnpm build:backend)"
run_in "$REPO_ROOT" pnpm build:backend

# ── 4. Mobile native modules (Rust → XCFramework) ────────────────────────────
if [[ $SKIP_NATIVE -eq 0 ]]; then
  step "4/5  Building mobile native modules (this can take 10–20 min)"
  run_in "$REPO_ROOT/packages/mobile" pnpm build:native
else
  step "4/5  Skipping native build (--skip-native)"
fi

# CRS re-download if requested (after native build, since download script lives under packages/mobile/scripts/)
if [[ $RESET_CRS -eq 1 ]]; then
  step "4b  Re-downloading CRS files"
  if run_in "$REPO_ROOT/packages/mobile" pnpm build:crs; then
    log "CRS download finished"
    warn "If Xcode build later fails with 'CRS file not found', verify bn254.local + grumpkin.local"
    warn "are listed under wallet-mobile target → Build Phases → Copy Bundle Resources."
  else
    warn "CRS download failed — see CLAUDE.md troubleshooting."
  fi
fi

# ── 5. Mobile TS build + CocoaPods ───────────────────────────────────────────
step "5/5  Mobile TS build + CocoaPods"
run_in "$REPO_ROOT/packages/mobile/wallet-mobile" pnpm build:all
if [[ $SKIP_PODS -eq 0 ]]; then
  run_in "$REPO_ROOT/packages/mobile/wallet-mobile" pnpm build:pods
else
  warn "Skipping pod install (--skip-pods)"
fi

# ── Done ─────────────────────────────────────────────────────────────────────
ELAPSED=$(( $(date +%s) - START_TIME ))
MIN=$(( ELAPSED / 60 )); SEC=$(( ELAPSED % 60 ))
step "Done in ${MIN}m${SEC}s"
log "Next: pnpm launch:ios"
log "      (or open ios/wallet_mobile.xcworkspace in Xcode and Run)"
