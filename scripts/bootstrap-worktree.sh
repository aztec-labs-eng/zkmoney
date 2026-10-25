#!/usr/bin/env bash
# Prepares a fresh checkout or worktree for local builds and tests: submodule, install, contract artifacts, and a
# root build target (default build:web-deps). Contract artifacts are shared across worktrees through a cache keyed
# by the contract sources and the Aztec toolchain version, so only the first worktree pays the Noir compile.
#
# usage: pnpm bootstrap [build-target ...]     e.g. pnpm bootstrap build:sdk
# env:   OBSIDION_CONTRACTS_CACHE=<dir>        cache root (default ~/.cache/obsidion-wallet/contracts); "off" disables
set -euo pipefail

ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
# The Aztec toolchain pinned by `update-versions`, ahead of whatever `aztec-up` last made current.
AZTEC_VERSION=$(grep -o -- '--newVersion v\?[0-9a-zA-Z.-]*' package.json | head -1 | awk '{print $2}' | sed 's/^v//')
for d in "$HOME/.foundry/bin" "$HOME/.aztec/current/bin" "$HOME/.aztec/versions/$AZTEC_VERSION/bin"; do
  [ -d "$d" ] || continue
  # Move an existing entry to the front so the last directory listed wins.
  PATH=":$PATH:"
  PATH=${PATH//":$d:"/:}
  PATH="$d${PATH%:}"
done
export PATH
TARGETS=("$@")
[ ${#TARGETS[@]} -eq 0 ] && TARGETS=(build:web-deps)

step() { echo "==> $*"; }

# The submodule must exist before install: pnpm links vendor/oxide workspace members only if they are on disk, and the
# root `prepare` that checks it out runs after linking.
step "submodules"
git submodule update --init --recursive
step "pnpm install"
pnpm install --frozen-lockfile

ARTIFACTS=packages/contracts/src/artifacts/target
CACHE_ROOT=${OBSIDION_CONTRACTS_CACHE:-$HOME/.cache/obsidion-wallet/contracts}
# Inputs of build_contracts.sh, plus the tracked files it regenerates (TS wrappers, pinned VKs). `git hash-object`
# keeps this portable to macOS.
key() {
  local files
  files=$(git ls-files -co --exclude-standard -- packages/contracts/contracts packages/contracts/circuits \
    packages/contracts/src/artifacts packages/core/src/constants/index.ts \
    scripts/build_contracts.sh scripts/codegen.sh scripts/transform-artifact.js | grep -v '/target/' | sort)
  {
    aztec --version 2>/dev/null || echo "no-aztec"
    # build_contracts.sh also compiles Noir packages from vendor/oxide.
    git -C vendor/oxide rev-parse HEAD
    echo "$files"
    echo "$files" | git hash-object --stdin-paths
  } | git hash-object --stdin | cut -c1-16
}

# An uncommitted vendor/oxide edit is not in the key, so it must neither read nor fill the shared cache.
if [ -n "$(git -C vendor/oxide status --porcelain --untracked-files=no)" ]; then
  step "vendor/oxide has local changes: contract cache off"
  CACHE_ROOT=off
fi

if [ "$CACHE_ROOT" = off ]; then
  step "contract artifacts: cache off, compiling"
  pnpm build-contracts
else
  K=$(key)
  C=$CACHE_ROOT/$K
  if [ -d "$C/target" ]; then
    step "contract artifacts: cache hit $K"
    rm -rf "$ARTIFACTS"
    mkdir -p "$(dirname "$ARTIFACTS")"
    cp -r "$C/target" "$ARTIFACTS"
  else
    step "contract artifacts: cache miss $K, compiling"
    pnpm build-contracts
    # A compile that rewrote tracked generated files means this checkout's inputs disagree; do not share its output.
    if [ "$(key)" = "$K" ] && [ ! -e "$C" ]; then
      mkdir -p "$CACHE_ROOT"
      tmp=$(mktemp -d "$CACHE_ROOT/.tmp.XXXXXX")
      cp -r "$ARTIFACTS" "$tmp/target"
      mv "$tmp" "$C" 2>/dev/null || rm -rf "$tmp"
    fi
  fi
fi

for t in "${TARGETS[@]}"; do
  step "pnpm $t"
  pnpm "$t"
done
step "done"
