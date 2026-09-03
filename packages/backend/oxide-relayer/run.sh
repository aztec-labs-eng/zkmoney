#!/usr/bin/env bash
# Runs oxide's upstream relayer against the local SANDBOX only. It sweeps SIPA
# deposits AND finalizes zero-tip L2->L1 withdrawals via the Atlatl Pool, from
# source at the vendor/oxide pin (configuration only, no fork). Production and
# staging withdrawal finalization is run by OXIDE's own hosted relayer; this
# script is sandbox tooling and has no production path.
#
# Withdrawals ride --allow-unprofitable: the relayer EOA (a local anvil key)
# absorbs the finalization gas, so the SubsidyManager (passed from the manifest
# as both the deposit and withdrawal subsidy-manager) needs no reward funding.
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
#   ./run.sh [--rebuild | --build-only] [extra relayer args…]
#   Config comes from a gitignored .env.sandbox (written by deploySandboxOxide.ts,
#   which sets OXIDE_RELAYER_MODES=deposits,l1-operations — l1-operations submits
#   broadcast L1 operations such as swap-on-withdraw escrow deploys, with the
#   caveat on --allow-unprofitable below); inline env
#   vars still override it. Withdrawals additionally need a registered enclave
#   (FleetSigner.connect fails without one), so add them once one is registered
#   (start-servers-sandbox.sh --with-enclave does this).
#
# Env (any of these can live in .env.sandbox instead of the command line):
#   L1_PRIVATE_KEY         required — the relayer EOA key (a local anvil key;
#                          any key boots with --disable-submission true)
#   OXIDE_ENV_REGISTRY_URL required — the local sandbox manifest URL/path
#                          (config-service's /oxide/sandbox.json); no default,
#                          so a missing sandbox manifest fails loudly here
#   L1_RPC_URL             optional L1 RPC (default: http://localhost:8545)
#   AZTEC_NODE_URL         optional Aztec node RPC (default: http://localhost:8080)
#   RELAYER_WORKDIR        optional override for the runtime copy location
#
# --deposit-subsidy-manager (and --withdrawal-subsidy-manager in withdrawals
# mode) are read from the live sandbox manifest at every start — the manager
# rolls with each deployment and a stale value points at a retired contract.
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"

# Local secrets/overrides: auto-load the gitignored .env.sandbox (KEY=value per
# line) so L1_PRIVATE_KEY etc. stay out of the command line and shell history.
# Values already set in the environment win, so `L1_PRIVATE_KEY=… ./run.sh` still
# overrides the file.
ENV_FILE="${ENV_FILE:-$SERVICE_DIR/.env.sandbox}"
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

REBUILD=0
BUILD_ONLY=0
while [[ "${1:-}" == "--rebuild" || "${1:-}" == "--build-only" ]]; do
  [[ "$1" == "--rebuild" ]] && REBUILD=1
  [[ "$1" == "--build-only" ]] && BUILD_ONLY=1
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

# Manifest version key: the wallet's pin unless overridden (deploySandboxOxide writes it to .env.sandbox).
OXIDE_VERSION="${OXIDE_VERSION:-$(cd "$REPO_ROOT/packages/backend" && node -e 'import("@obsidion/core/constants").then(m => console.log(m.OXIDE_SANDBOX_VERSION_KEY))')}"

# Required to run (not to --build-only); a missing manifest fails loudly here, not mid-run.
ENV_REGISTRY_URL="${OXIDE_ENV_REGISTRY_URL:?set OXIDE_ENV_REGISTRY_URL, written to .env.sandbox by deploySandboxOxide.ts}"
# The relayer's state DB is deployment-scoped: it refuses to reuse one deployment's
# DB for another. Namespace the sqlite file by l2Token fingerprint — the manifest name is
# stable across redeploys at the same URL (always "sandbox" locally), and the portal is
# no better (CREATE-deterministic on a fresh anvil: same deployer key and nonces
# reproduce the same address). l2Token is the key the relayer's own
# "state database deployment mismatch" guard compares, and it varies per deployment. The
# `{portal}` placeholder in the path is the relayer's own: it substitutes each deployment's
# portal when a rolled manifest holds several, one DB per portal.
read -r SUBSIDY_MANAGER WITHDRAWAL_SUBSIDY_MANAGER L2_TOKEN <<<"$(node -e '
fetch(process.argv[1]).then(r => r.json()).then(m => {
  const c = m.versions?.[process.argv[2]]?.current
  if (!c?.depositSubsidyManager) throw new Error("no versions." + process.argv[2] + ".current.depositSubsidyManager in the manifest")
  if (!c.withdrawalSubsidyManager) throw new Error("no versions." + process.argv[2] + ".current.withdrawalSubsidyManager in the manifest")
  if (!c.l2Token) throw new Error("no versions." + process.argv[2] + ".current.l2Token in the manifest")
  console.log(c.depositSubsidyManager, c.withdrawalSubsidyManager, c.l2Token)
})' "$ENV_REGISTRY_URL" "$OXIDE_VERSION")"
# Tag on l2Token (the relayer adds the portal): keying on the manifest basename would fork the DB when the same
# deployment is later served from a different file (e.g. a roll moves it into the historic
# manifest), losing the relayer's prior discoveries for that deployment.
DEPLOYMENT_TAG="$(echo "$L2_TOKEN" | cut -c3-10 | tr '[:upper:]' '[:lower:]')"
echo "== manifest: $ENV_REGISTRY_URL =="
echo "== subsidyManager (live manifest): $SUBSIDY_MANAGER =="
echo "== withdrawalSubsidyManager (live manifest): $WITHDRAWAL_SUBSIDY_MANAGER =="
echo "== state db tag: $DEPLOYMENT_TAG =="

# The Pool draws deposit and withdrawal subsidies from distinct manager contracts,
# both published in the sandbox manifest. Each is passed for its address but left
# unfunded — --allow-unprofitable covers withdrawals too, so the relayer finalizes
# exits by absorbing the gas itself instead of drawing a subsidy reward.
#
# The flag also removes the floor for l1-operations, and there it is currently HARMFUL: the
# submitter accepts a zero-payout quote, so it fires the escrow `deploy` while the withdrawal is
# still in flight. That call is a balance-gated no-op, mines successfully, and the operation is
# marked `executed` for good — so the swap never runs once the funds land. It cannot simply be
# turned off either: ChainlinkPriceOracle resolves to the MAINNET feed address on a local devnet
# and nothing etches a stub there, so pricing a minPayout would throw. The fix is upstream (defer a
# zero-payout operation under every policy); until the pin carries it, complete a sandbox swap by
# calling SwapEscrowFactory.deploy yourself.
#
# deposits-only is the baseline; withdrawals additionally need a registered
# enclave. --resolver-scope all is the relayer's own CLI default, stated explicitly.
MODES="${OXIDE_RELAYER_MODES:-deposits}"
ARGS=(run
  --deployment-env-manifest "$ENV_REGISTRY_URL" --version "$OXIDE_VERSION"
  --read-l1-rpc "${L1_RPC_URL:-http://localhost:8545}"
  --aztec-node "${AZTEC_NODE_URL:-http://localhost:8080}"
  --modes "$MODES"
  --signer env --private-key-env L1_PRIVATE_KEY
  --deposit-subsidy-manager "$SUBSIDY_MANAGER"
  --resolver-scope all
  --allow-unprofitable "${OXIDE_RELAYER_ALLOW_UNPROFITABLE:-true}"
  # {portal} is resolved per deployment by the relayer: one manifest can serve several
  # (a roll leaves the retired ones in history[]), and it refuses to let them share a
  # database. The l2Token tag still scopes the whole set to one anvil run.
  --sqlite-path "$WORKDIR/oxide-relayer.$DEPLOYMENT_TAG.{portal}.sqlite3")
if [[ "$MODES" == *withdrawals* ]]; then
  ARGS+=(--withdrawal-subsidy-manager "$WITHDRAWAL_SUBSIDY_MANAGER")
fi

exec node "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" "${ARGS[@]}" "$@"
