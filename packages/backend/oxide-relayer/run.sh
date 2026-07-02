#!/usr/bin/env bash
# Run oxide's upstream relayer in deposits mode against the live dev.json
# deployment, from source at the vendor/oxide pin. This is the SIPA deposit
# path's sweeper — configuration only, no fork.
#
# The relayer is built and run from a SELF-CONTAINED COPY of
# vendor/oxide/yarn-project under ./runtime (gitignored). Building it
# in-place inside vendor/oxide does not work: the wallet's pnpm install
# plants node_modules inside the vendored packages, so an in-tree yarn build
# mixes two copies of @aztec/foundation (pnpm's and yarn's) and `instanceof
# EthAddress` checks fail at runtime ("address.replace is not a function" in
# TEEPortalContract). One module realm per process — hence the copy. This
# directory is deliberately NOT a pnpm workspace member for the same reason.
#
# Usage:
#   L1_PRIVATE_KEY=0x… ./run.sh [--rebuild] [extra relayer args…]
#   L1_PRIVATE_KEY=0x… pnpm start                  # real sweeps (funded EOA)
#   L1_PRIVATE_KEY=0x… pnpm start:dry              # boot/idle check, never signs
#
# Env:
#   L1_PRIVATE_KEY    required — the relayer EOA key (funded with Sepolia ETH
#                     for real sweeps; any key boots with --disable-submission)
#   SEPOLIA_RPC_URL   optional L1 RPC (default: publicnode)
#   AZTEC_NODE_URL    optional v4 node RPC (default: v4.testnet.rpc.aztec-labs.com)
#   RELAYER_WORKDIR   optional override for the runtime copy location
#
# `--subsidy-manager` is read from live dev.json at every start — it rolls
# with each deployment and a stale value points at a retired contract.
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SERVICE_DIR" rev-parse --show-toplevel)"
VENDOR="$REPO_ROOT/vendor/oxide"
WORKDIR="${RELAYER_WORKDIR:-$SERVICE_DIR/runtime}"
ENV_REGISTRY_URL="https://d1162cdsa8f9md.cloudfront.net/dev.json"
RESOLVER_ALLOWLIST="0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871"

REBUILD=0
BUILD_ONLY=0
while [[ "${1:-}" == "--rebuild" || "${1:-}" == "--build-only" ]]; do
  [[ "$1" == "--rebuild" ]] && REBUILD=1
  [[ "$1" == "--build-only" ]] && { REBUILD=1; BUILD_ONLY=1; }
  shift
done

if [[ "$BUILD_ONLY" == "0" ]]; then
  : "${L1_PRIVATE_KEY:?set L1_PRIVATE_KEY (any key works with --disable-submission true)}"
fi

if [[ ! -f "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" || "$REBUILD" == "1" ]]; then
  echo "== building relayer runtime copy in $WORKDIR =="
  mkdir -p "$WORKDIR"
  rsync -a --delete --exclude node_modules --exclude dest "$VENDOR/yarn-project" "$WORKDIR/"
  # noir artifacts the yarn build's codegen steps read (built in-tree by
  # `pnpm build-contracts`; the refund-circuit JSONs are the checked-in stubs).
  for pkg in asserted_token_contract sipa_broadcaster_contract; do
    mkdir -p "$WORKDIR/noir-projects/$pkg/target"
    cp "$REPO_ROOT/packages/contracts/src/artifacts/target/$pkg/"*.json "$WORKDIR/noir-projects/$pkg/target/"
  done
  rsync -a "$VENDOR/noir-projects/frozen_deposit_refund" "$VENDOR/noir-projects/frozen_notes_refund" \
    "$VENDOR/noir-projects/unprocessed_deposit_refund" "$WORKDIR/noir-projects/"
  (cd "$WORKDIR/yarn-project" && yarn install --immutable && yarn workspaces foreach -Rpt --from @oxide/oxide-relayer run build)
fi

if [[ "$BUILD_ONLY" == "1" ]]; then
  echo "== build complete: $WORKDIR/yarn-project/oxide-relayer/dest =="
  exit 0
fi

SUBSIDY_MANAGER="$(node -e '
fetch(process.argv[1]).then(r => r.json()).then(m => {
  const v = m.versions?.v4?.current?.subsidyManager
  if (!v) throw new Error("no versions.v4.current.subsidyManager in dev.json")
  console.log(v)
})' "$ENV_REGISTRY_URL")"
echo "== subsidyManager (live dev.json): $SUBSIDY_MANAGER =="

exec node "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" run \
  --env-registry "$ENV_REGISTRY_URL" --version v4 \
  --l1-rpc "${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}" \
  --aztec-node "${AZTEC_NODE_URL:-https://v4.testnet.rpc.aztec-labs.com}" \
  --modes deposits \
  --signer env --private-key-env L1_PRIVATE_KEY \
  --subsidy-manager "$SUBSIDY_MANAGER" \
  --resolver-scope allowlist --resolver-allowlist "$RESOLVER_ALLOWLIST" \
  --allow-unprofitable true \
  --sqlite-path "$WORKDIR/oxide-relayer.sqlite3" \
  "$@"
