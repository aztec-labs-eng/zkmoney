#!/usr/bin/env bash
# Run oxide's upstream relayer in deposits+withdrawals mode against the live
# staging deployment (override via ENV_REGISTRY_URL), from source at the
# vendor/oxide pin. This sweeps SIPA deposits AND finalizes zero-tip L2->L1
# withdrawals via the Atlatl Pool — configuration only, no fork. Withdrawals
# ride --allow-unprofitable: the relayer EOA absorbs the finalization gas, so
# the SubsidyManager (passed from the manifest) needs no reward funding.
#
# The relayer is built and run from a SELF-CONTAINED COPY of
# vendor/oxide/yarn-project under ./runtime (gitignored). Building it
# in-place inside vendor/oxide does not work: the wallet's pnpm install
# plants node_modules inside the vendored packages, so an in-tree yarn build
# mixes two copies of @aztec/foundation (pnpm's and yarn's) and `instanceof
# EthAddress` checks fail at runtime ("address.replace is not a function" in
# OxidePortalContract). One module realm per process — hence the copy. This
# directory is deliberately NOT a pnpm workspace member for the same reason.
#
# Usage:
#   ./run.sh [--rebuild] [extra relayer args…]
#   Config comes from a gitignored .env (copy .env.example and fill it in);
#   inline env vars still override it, e.g. `L1_PRIVATE_KEY=0x… ./run.sh`,
#   `pnpm start` (real sweeps), or `pnpm start:dry` (boot/idle, never signs).
#
#   NETWORK=sandbox switches to the local sandbox: config comes from .env.sandbox (written by
#   deploySandboxOxide.ts) instead of .env, the manifest is the local address-registry, and modes
#   default to deposits-only (no enclave to back withdrawals until it's registered — set
#   OXIDE_RELAYER_MODES=deposits,withdrawals once it is).
#
# Env (any of these can live in .env instead of the command line):
#   L1_PRIVATE_KEY    required — the relayer EOA key (funded with Sepolia ETH
#                     for real sweeps; any key boots with --disable-submission)
#   SEPOLIA_RPC_URL   optional L1 RPC. Default is publicnode, which rate-limits
#                     and rejects archive log queries — point this at your own
#                     Alchemy/Infura endpoint for reliable sweeps.
#   AZTEC_NODE_URL    optional v4 node RPC (default: v4.testnet.rpc.aztec-labs.com)
#   RELAYER_WORKDIR   optional override for the runtime copy location
#   ENV_REGISTRY_URL  optional manifest override (default: staging.json — the
#                     operative channel; dev.json is a DIFFERENT deployment)
#   RESOLVER_ALLOWLIST optional resolver-owner override. The default is the
#                     staging operator EOA; like every per-deployment address
#                     it rotates on oxide rolls — refresh from the live
#                     registry's getResolvers() alongside the vendor pin, or
#                     discovery scopes to a ghost and sweeps nothing.
#
# `--subsidy-manager` is read from the live manifest at every start — it rolls
# with each deployment and a stale value points at a retired contract.
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"
NETWORK="${NETWORK:-staging}"

# Local secrets/overrides: auto-load a gitignored .env (KEY=value per line) so
# L1_PRIVATE_KEY, SEPOLIA_RPC_URL, etc. stay out of the command line and shell
# history. Values already set in the environment win, so `L1_PRIVATE_KEY=… ./run.sh`
# still overrides the file.
if [[ "$NETWORK" == "sandbox" ]]; then
  ENV_FILE="${ENV_FILE:-$SERVICE_DIR/.env.sandbox}"
else
  ENV_FILE="${ENV_FILE:-$SERVICE_DIR/.env}"
fi
if [[ -f "$ENV_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"                 # trim leading whitespace
    [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
    key="${line%%=*}"; val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"                    # trim trailing whitespace on the key
    [[ -z "$key" ]] && continue
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"  # strip paired quotes
    if [[ -z "${!key:-}" ]]; then export "$key=$val"; fi
  done < "$ENV_FILE"
fi

REPO_ROOT="$(git -C "$SERVICE_DIR" rev-parse --show-toplevel)"
VENDOR="$REPO_ROOT/vendor/oxide"
WORKDIR="${RELAYER_WORKDIR:-$SERVICE_DIR/runtime}"
# Rebuild the runtime copy whenever vendor/oxide moves (the stamp records the
# sha it was built from), so a bumped pin never silently runs a stale relayer.
STAMP="$WORKDIR/.vendor-sha"
VENDOR_SHA="$(git -C "$VENDOR" rev-parse HEAD)"
RESOLVER_PINNED_JSON="$VENDOR/noir-projects/resolver_circuit/pinned/resolver_circuit.json"
RESOLVER_PINNED_VK="$VENDOR/noir-projects/resolver_circuit/pinned/vk"
RUNTIME_RESOLVER_PINNED_JSON="$WORKDIR/noir-projects/resolver_circuit/pinned/resolver_circuit.json"
RUNTIME_RESOLVER_PINNED_VK="$WORKDIR/noir-projects/resolver_circuit/pinned/vk"
if [[ "$NETWORK" == "sandbox" ]]; then
  ENV_REGISTRY_URL="${OXIDE_ENV_REGISTRY_URL:?set OXIDE_ENV_REGISTRY_URL, written to .env.sandbox by deploySandboxOxide.ts}"
else
  ENV_REGISTRY_URL="${ENV_REGISTRY_URL:-https://d1g9k2awa2mp7i.cloudfront.net/staging.json}"
fi
RESOLVER_ALLOWLIST="${RESOLVER_ALLOWLIST:-0xe959F1c4F84C55c10114f3FA46a8DcFB51ab8d30}"
# The relayer's state DB is deployment-scoped: it hard-guards against a portal
# address mismatch and refuses to reuse one deployment's DB for another. Key the
# sqlite filename on the manifest's portal (not just its filename): switching
# between dev.json and staging.json — or a fresh sandbox deploy that rotates the
# portal — gets a fresh DB instead of tripping "state database deployment mismatch".
DEPLOYMENT_PORTAL="$(node -e '
fetch(process.argv[1]).then(r => r.json()).then(m => {
  const v = m.versions?.[process.argv[2]]?.current?.portal
  if (!v) throw new Error("no versions." + process.argv[2] + ".current.portal in the manifest")
  console.log(v)
})' "$ENV_REGISTRY_URL" "${OXIDE_VERSION:-v4}")"
DEPLOYMENT_TAG="$(basename "$ENV_REGISTRY_URL" .json).${DEPLOYMENT_PORTAL:0:10}"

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

[[ -f "$RESOLVER_PINNED_JSON" && -f "$RESOLVER_PINNED_VK" ]] || {
  echo "ERROR: resolver_circuit pinned artifacts not found. Run scripts/build-oxide-resolver-circuit.sh first." >&2
  exit 1
}

if [[ ! -f "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" || "$REBUILD" == "1" || "$(cat "$STAMP" 2>/dev/null)" != "$VENDOR_SHA" || ! -f "$RUNTIME_RESOLVER_PINNED_JSON" || ! -f "$RUNTIME_RESOLVER_PINNED_VK" ]]; then
  echo "== building relayer runtime copy in $WORKDIR (vendor $VENDOR_SHA) =="
  mkdir -p "$WORKDIR"
  rsync -a --delete --exclude node_modules --exclude dest "$VENDOR/yarn-project" "$WORKDIR/"
  # noir artifacts the yarn build's codegen steps read (built in-tree by
  # `pnpm build-contracts`; the refund-circuit JSONs are the checked-in stubs).
  for pkg in oxide_token_contract sipa_broadcaster_contract; do
    mkdir -p "$WORKDIR/noir-projects/$pkg/target"
    cp "$REPO_ROOT/packages/contracts/src/artifacts/target/$pkg/"*.json "$WORKDIR/noir-projects/$pkg/target/"
  done
  rsync -a "$VENDOR/noir-projects/frozen_deposit_refund" "$VENDOR/noir-projects/frozen_notes_refund" \
    "$VENDOR/noir-projects/unprocessed_deposit_refund" "$WORKDIR/noir-projects/"
  mkdir -p "$WORKDIR/noir-projects/resolver_circuit/pinned"
  cp "$RESOLVER_PINNED_JSON" "$WORKDIR/noir-projects/resolver_circuit/pinned/"
  cp "$RESOLVER_PINNED_VK" "$WORKDIR/noir-projects/resolver_circuit/pinned/"
  (cd "$WORKDIR/yarn-project" && yarn install --immutable && yarn workspaces foreach -Rpt --from @oxide/oxide-relayer run build)
  echo "$VENDOR_SHA" > "$STAMP"
fi

if [[ "$BUILD_ONLY" == "1" ]]; then
  echo "== build complete: $WORKDIR/yarn-project/oxide-relayer/dest =="
  exit 0
fi

SUBSIDY_MANAGER="$(node -e '
fetch(process.argv[1]).then(r => r.json()).then(m => {
  const v = m.versions?.v4?.current?.subsidyManager
  if (!v) throw new Error("no versions.v4.current.subsidyManager in the manifest")
  console.log(v)
})' "$ENV_REGISTRY_URL")"
echo "== manifest: $ENV_REGISTRY_URL =="
echo "== subsidyManager (live manifest): $SUBSIDY_MANAGER =="

# --subsidy-manager doubles as the withdrawal SubsidyManager: the relayer's
# --withdrawal-subsidy-manager falls back to it when unset, so withdrawals mode
# needs no extra flag. The manager is passed for its address but left unfunded —
# --allow-unprofitable now covers withdrawals too, so the relayer finalizes
# zero-tip exits by absorbing the gas itself instead of drawing a subsidy reward.
if [[ "$NETWORK" == "sandbox" ]]; then
  # B1 baseline is deposits-only: withdrawals need a registered enclave (RemoteTeeSigner.connect
  # would fail without one). --resolver-scope all is the relayer's own CLI default, stated
  # explicitly. Override modes once the enclave is registered: OXIDE_RELAYER_MODES=deposits,withdrawals.
  exec node "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" run \
    --env-registry "$ENV_REGISTRY_URL" --version "${OXIDE_VERSION:-v4}" \
    --l1-rpc "${L1_RPC_URL:-http://localhost:8545}" \
    --aztec-node "${AZTEC_NODE_URL:-http://localhost:8080}" \
    --modes "${OXIDE_RELAYER_MODES:-deposits}" \
    --signer env --private-key-env L1_PRIVATE_KEY \
    --subsidy-manager "$SUBSIDY_MANAGER" \
    --resolver-scope all \
    --allow-unprofitable "${OXIDE_RELAYER_ALLOW_UNPROFITABLE:-true}" \
    --sqlite-path "$WORKDIR/oxide-relayer.$DEPLOYMENT_TAG.sqlite3" \
    "$@"
else
  exec node "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" run \
    --env-registry "$ENV_REGISTRY_URL" --version v4 \
    --l1-rpc "${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}" \
    --aztec-node "${AZTEC_NODE_URL:-https://v4.testnet.rpc.aztec-labs.com}" \
    --modes deposits,withdrawals \
    --signer env --private-key-env L1_PRIVATE_KEY \
    --subsidy-manager "$SUBSIDY_MANAGER" \
    --resolver-scope allowlist --resolver-allowlist "$RESOLVER_ALLOWLIST" \
    --allow-unprofitable true \
    --sqlite-path "$WORKDIR/oxide-relayer.$DEPLOYMENT_TAG.sqlite3" \
    "$@"
fi
