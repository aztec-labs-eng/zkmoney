#!/usr/bin/env bash
# Builds the card repository (vendor/zkmoney-card) with its own toolchain: corepack pnpm 12 and the aztec of the pinned
# SDK. It installs the card workspace, does the pool build, compiles the contracts, and builds @zkmoney-card/wallet,
# the browser package that the workspace member vendor/zkmoney-card/packages/wallet exports from its dist/. `pnpm
# build:card` and the SANDBOX_CARD=1 step of sandbox-up.sh run it.
#
# SANDBOX_CARD_DIR names another checkout of the card repository; the script then does not touch the submodule. A
# relative path counts from the directory of the command. A stamp in <checkout>/target/wallet-sandbox.stamp names the
# card source (card_source_key of lib.sh: the commit and the uncommitted changes), the oxide commit and the lockfile.
# With a current stamp and a built dist/, the script does nothing.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../../../.." && pwd)"
SANDBOX_ENV_DIR="$REPO_ROOT/packages/tooling/sandbox-env"
AZTEC_VERSION="${AZTEC_VERSION:-$(node -p "require('$SANDBOX_ENV_DIR/package.json').dependencies['@aztec-labs/aztec.js'].replace(/^v/, '')")}"
AZTEC_BIN_DIR="$HOME/.aztec/versions/$AZTEC_VERSION/bin"
# shellcheck source=lib.sh
. "$HERE/lib.sh"
CARD_DIR=$(card_dir)

# Fails when the checkout at $1 is not at the commit $2 that its parent pins. A pin comes from the index (`:path`), as
# `git submodule update` reads it.
card_pinned() {
  local head
  head=$(git -C "$1" rev-parse HEAD)
  [ "$head" = "$2" ] || { echo "$1 is at $head, not at its pin $2" >&2; return 1; }
}

if [ -z "${SANDBOX_CARD_DIR:-}" ]; then
  # .gitmodules says `update = none`, so a plain submodule update skips this private repository.
  git -C "$REPO_ROOT" -c submodule.vendor/zkmoney-card.update=checkout submodule update --init vendor/zkmoney-card
  card_pinned "$CARD_DIR" "$(git -C "$REPO_ROOT" rev-parse :vendor/zkmoney-card)"
fi
git -C "$CARD_DIR" submodule update --init vendor/oxide
card_pinned "$CARD_DIR/vendor/oxide" "$(git -C "$CARD_DIR" rev-parse :vendor/oxide)"

stamp="$CARD_DIR/target/wallet-sandbox.stamp"
source_key=$(card_source_key "$CARD_DIR")
oxide_head=$(git -C "$CARD_DIR/vendor/oxide" rev-parse HEAD)
lock=$(cksum < "$CARD_DIR/pnpm-lock.yaml")
key="$source_key $oxide_head $lock"
if [ "$(cat "$stamp" 2>/dev/null)" = "$key" ] && [ -f "$CARD_DIR/packages/wallet/dist/index.js" ]; then
  echo "card build is current"
  exit 0
fi
rm -f "$stamp"
cd "$CARD_DIR"
# The pool build prefers aztec-forge, and the contract build needs the aztec of the pinned SDK.
export PATH="$AZTEC_BIN_DIR:$PATH"
corepack pnpm install --frozen-lockfile
corepack pnpm build-pool
corepack pnpm --dir e2e compile
corepack pnpm --filter @zkmoney-card/wallet build
mkdir -p target
echo "$key" > "$stamp"
