#!/usr/bin/env bash
# Wipe build artifacts and rebuild the monorepo from scratch.
#
# Default: deletes build outputs only (dist/, *.tsbuildinfo, contract artifacts) and rebuilds.
# Preserves: node_modules, lockfiles, .env, DB volumes, git state.
#
# Use --help to see opt-in flags for heavier resets.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
START_TIME=$(date +%s)

# ── Defaults ─────────────────────────────────────────────────────────────────
RESET_DEPS=0
RESET_DB=0
ASSUME_YES=0

usage() {
  cat <<'EOF'
Usage: scripts/nuke-and-rebuild.sh [flags]

Default (no flags): wipe build artifacts and rebuild. Preserves deps, lockfiles,
.env, DB volumes, and git state.

Flags:
  --reset-deps    Also wipe all node_modules + pnpm-lock.yaml; reinstall.
  --reset-db      docker compose down -v on backend DB stacks (DESTROYS DB DATA).
  -y, --yes       Skip confirmation prompt.
  -h, --help      Show this help.

True from-scratch (slow):
  scripts/nuke-and-rebuild.sh --reset-deps
EOF
}

# ── Parse flags ──────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --reset-deps)  RESET_DEPS=1 ;;
    --reset-db)    RESET_DB=1 ;;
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
[[ -f "$REPO_ROOT/pnpm-workspace.yaml" && -d "$REPO_ROOT/packages" ]] \
  || fail "Expected to find pnpm-workspace.yaml and packages/ — is REPO_ROOT correct? ($REPO_ROOT)"
command -v pnpm >/dev/null || fail "pnpm not found in PATH"

# Ensure the vendored oxide submodule is checked out. The @oxide/* workspace
# packages (oxide-lib, tee-attestation, tee-enclave, l1-contracts, oxide-client,
# escape-door-proof) live in vendor/oxide and are real workspace:* deps of sdk.
# The root `prepare` hook would init the submodule on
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

# The vendored oxide l1-contracts build (SDK prebuild → build-oxide-tee.mjs)
# runs `yarn install`, and that project pins yarn@4.5.2 via corepack. yarn is not
# a dependency we install, so make sure the corepack-managed shim exists.
if ! command -v yarn >/dev/null 2>&1; then
  if command -v corepack >/dev/null 2>&1; then
    step "Pre-flight: enabling corepack (provides yarn shim for vendored oxide build)"
    corepack enable 2>/dev/null || warn "corepack enable failed — run it manually if the vendor oxide prebuild fails"
  else
    warn "yarn not found and corepack unavailable — the vendor oxide prebuild (build-oxide-tee.mjs) will fail."
    warn "  → use Node ≥ 16.10 (ships corepack) and run 'corepack enable', or 'npm i -g yarn@4.5.2'."
  fi
fi

# ── Plan summary ─────────────────────────────────────────────────────────────
step "Plan"
log "Repo:        $REPO_ROOT"
log "Will wipe:   dist/, *.tsbuildinfo, contracts artifacts"
log "Will keep:   node_modules, lockfiles, .env, DB volumes, git state"
[[ $RESET_DEPS -eq 1 ]]  && warn "--reset-deps:  will also wipe ALL node_modules + lockfiles and reinstall"
[[ $RESET_DB -eq 1 ]]    && warn "--reset-db:    will DESTROY local Postgres data (docker compose down -v)"

if [[ $ASSUME_YES -eq 0 ]]; then
  printf '\nProceed? [y/N] '
  read -r answer
  [[ "$answer" =~ ^[yY]$ ]] || { echo "Aborted."; exit 0; }
fi

# ── 1. Wipe build artifacts ──────────────────────────────────────────────────
step "1/3  Wiping build artifacts"

# Root packages: dist/ + tsbuildinfo
for pkg in core contracts sdk front-core proving-progress web-bench; do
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

# NOTE: packages/contracts/circuits/zkJWT/target/ is a sub-project with its own Nargo.toml, not
# built by packages/contracts/scripts/build_contracts.sh. We deliberately leave it alone — wiping
# would strand it with no rebuild path.

# pxe-* runtime dirs (SDK + backend create these)
find "$REPO_ROOT/packages" -type d -name 'pxe-*' -prune -exec rm -rf {} + 2>/dev/null || true

# ── 1b–1c. Optional resets ───────────────────────────────────────────────────
if [[ $RESET_DEPS -eq 1 ]]; then
  step "1b  Wiping node_modules + lockfiles"
  find "$REPO_ROOT/packages" -name node_modules -type d -prune -exec rm -rf {} + 2>/dev/null || true
  find "$REPO_ROOT/packages" -name pnpm-lock.yaml -type f -exec rm -f {} + 2>/dev/null || true
  rm_path "$REPO_ROOT/node_modules" "$REPO_ROOT/pnpm-lock.yaml"
fi

if [[ $RESET_DB -eq 1 ]]; then
  step "1c  Tearing down backend DB stacks (docker compose down -v)"
  if command -v docker >/dev/null 2>&1; then
    for dir in "$REPO_ROOT/packages/backend/"*/ "$REPO_ROOT/packages/tooling/sandbox-env/"*/; do
      if [[ -f "$dir/docker-compose.yml" ]]; then
        (cd "$dir" && docker compose down -v 2>&1) || warn "  $(basename "$dir"): compose down failed (continuing)"
      fi
    done
  else
    warn "docker not in PATH — skipping docker volume wipe"
  fi
fi

# ── 2. Reinstall deps (only if --reset-deps) ─────────────────────────────────
if [[ $RESET_DEPS -eq 1 ]]; then
  step "2/3  Reinstalling dependencies"
  run_in "$REPO_ROOT" pnpm install
else
  step "2/3  Skipping pnpm install (deps preserved; pass --reset-deps to refresh)"
  warn_if_deps_stale "$REPO_ROOT" "root workspace"
fi

# ── 3. Root build chain ──────────────────────────────────────────────────────
# Order: Noir contracts → TS backend chain. pnpm build:backend only typechecks TS;
# Noir compilation remains a separate entry point.
step "3/3  Compiling Noir contracts (pnpm build-contracts)"
run_in "$REPO_ROOT" pnpm build-contracts

step "3/3  Building TS backend chain (pnpm build:backend)"
run_in "$REPO_ROOT" pnpm build:backend

# ── Done ─────────────────────────────────────────────────────────────────────
ELAPSED=$(( $(date +%s) - START_TIME ))
MIN=$(( ELAPSED / 60 )); SEC=$(( ELAPSED % 60 ))
step "Done in ${MIN}m${SEC}s"
log "Next: pnpm sandbox:up"
