#!/usr/bin/env bash
# Prepares a fresh checkout or worktree for local builds and tests: submodule, install, contract artifacts, and a
# root build target (default build:web-deps). Contract artifacts and Oxide's forge output are shared across worktrees
# through caches keyed by their sources and toolchain versions, so only the first worktree pays the Noir and Solidity
# compiles.
#
# usage: pnpm bootstrap [build-target ...]     e.g. pnpm bootstrap build:sdk
# env:   OBSIDION_BUILD_CACHE=<dir>            cache root (default ~/.cache/obsidion-wallet); "off" disables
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

CACHE_ROOT=${OBSIDION_BUILD_CACHE:-$HOME/.cache/obsidion-wallet}
# Inputs of build_contracts.sh, plus the tracked files it regenerates (TS wrappers, pinned VKs). `git hash-object`
# keeps this portable to macOS.
contracts_key() {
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
# build-oxide-tee.mjs skips the forge compile when this directory holds the artifacts and its pin stamp.
OXIDE_L1_DIST=vendor/oxide/dist/l1_contracts
# Same inputs as CI's dist cache of this directory (build-dist-chain), plus the forge version.
forge_key() {
  {
    git -C vendor/oxide rev-parse HEAD
    echo "$AZTEC_VERSION"
    forge --version 2>/dev/null || echo "no-forge"
    git hash-object scripts/build-oxide-tee.mjs packages/oxide-build/package.json pnpm-lock.yaml
  } | git hash-object --stdin | cut -c1-16
}

# An uncommitted vendor/oxide edit is in neither key, so it must neither read nor fill the shared caches.
if [ -n "$(git -C vendor/oxide status --porcelain --untracked-files=no)" ]; then
  step "vendor/oxide has local changes: caches off"
  CACHE_ROOT=off
fi

# restore <name> <key> <dir>: copy a cached <dir> into place; fails on a miss.
restore() {
  [ "$CACHE_ROOT" != off ] && [ -d "$CACHE_ROOT/$1/$2/out" ] || return 1
  rm -rf "$3"
  mkdir -p "$(dirname "$3")"
  cp -r "$CACHE_ROOT/$1/$2/out" "$3"
}
store() {
  [ "$CACHE_ROOT" != off ] && [ -d "$3" ] && [ ! -d "$CACHE_ROOT/$1/$2/out" ] || return 0
  mkdir -p "$CACHE_ROOT/$1"
  local tmp dest="${CACHE_ROOT:?}/$1/$2"
  tmp=$(mktemp -d "$CACHE_ROOT/$1/.tmp.XXXXXX")
  cp -r "$3" "$tmp/out"
  # Replace only an incomplete entry: another worktree may have published this key during the copy.
  [ -d "$dest/out" ] || rm -rf "${dest:?}"
  # mv into an entry that exists by now nests tmp inside it.
  mv "$tmp" "$dest" 2>/dev/null || true
  rm -rf "${tmp:?}" "${dest:?}/${tmp##*/}"
}

ARTIFACTS=packages/contracts/src/artifacts/target
CK=$(contracts_key)
if restore contracts "$CK" "$ARTIFACTS"; then
  step "contract artifacts: cache hit $CK"
else
  step "contract artifacts: cache miss $CK, compiling"
  pnpm build-contracts
  # A compile that rewrote tracked generated files means this checkout's inputs disagree; do not share its output.
  [ "$(contracts_key)" = "$CK" ] && store contracts "$CK" "$ARTIFACTS"
fi

FK=$(forge_key)
if [ ! -f "$OXIDE_L1_DIST/.vendor-sha" ] && restore oxide-forge "$FK" "$OXIDE_L1_DIST"; then
  step "oxide forge artifacts: cache hit $FK"
fi

for t in "${TARGETS[@]}"; do
  step "pnpm $t"
  pnpm "$t"
done
# Only output built from the current pin; a target that skipped oxide-build can leave an older pin's output here.
if [ "$(cat "$OXIDE_L1_DIST/.vendor-sha" 2>/dev/null)" = "$(git -C vendor/oxide rev-parse HEAD)" ]; then
  store oxide-forge "$FK" "$OXIDE_L1_DIST"
fi
step "done"
