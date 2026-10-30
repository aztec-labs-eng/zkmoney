#!/usr/bin/env bash
# Runs oxide's upstream relayer against the local SANDBOX only. It submits broadcast
# L1 operations, which release L2->L1 withdrawals through the portal and the plain
# withdrawal executor, from source at the vendor/oxide pin (configuration only, no
# fork). The resolver service sweeps SIPA deposits. Production and
# staging withdrawal finalization is run by OXIDE's own hosted relayer; this
# script is sandbox tooling and has no production path.
#
# Withdrawals ride --allow-unprofitable: the relayer EOA (a local anvil key)
# absorbs the finalization gas, so the subsidy contracts the relayer reads from
# the pinned manifest entry need no funding.
#
# The relayer is built and run from a SELF-CONTAINED COPY of
# vendor/oxide/yarn-project under ./runtime (gitignored). Building it
# in-place inside vendor/oxide does not work: the wallet's pnpm install
# plants node_modules inside the vendored packages, so an in-tree yarn build
# mixes two copies of @aztec-labs/foundation (pnpm's and yarn's) and `instanceof
# EthAddress` checks fail at runtime ("address.replace is not a function" in
# OxidePortalContract). One module realm per process — hence the copy. This
# directory is deliberately NOT a pnpm workspace member for the same reason.
#
# Usage:
#   ./run.sh [--rebuild | --build-only] [--build-test-signer] [extra relayer args…]
#   OXIDE_RELAYER_DRY=1 ./run.sh   (pnpm start:dry) runs the relayer with submission disabled
#   Config comes from a gitignored .env.sandbox (written by deploySandboxOxide.ts,
#   which sets OXIDE_RELAYER_MODES=l1-operations — the mode submits broadcast L1
#   operations such as withdrawal completions and swap-on-withdraw escrow deploys,
#   with the caveat on --allow-unprofitable below); inline env vars still override
#   it. Withdrawal completion needs a registered enclave (FleetSigner.connect fails
#   without one; start-servers-sandbox.sh --with-enclave registers the mock TEE).
#
# Env (any of these can live in .env.sandbox instead of the command line):
#   L1_PRIVATE_KEY         required — the relayer EOA key (a local anvil key);
#                          optional for a dry run, which then simulates from a random key
#   OXIDE_RELAYER_DRY      optional — 1 runs every check but sends nothing and records each
#                          skipped send as executed, so it keeps its own state DB
#   OXIDE_ENV_REGISTRY_URL required — the local sandbox manifest URL/path
#                          (config-service's /oxide/sandbox.json); no default,
#                          so a missing sandbox manifest fails loudly here
#   OXIDE_PORTAL           required — the deployment in `deployments[]` this
#                          relayer serves (deploySandboxOxide.ts writes the pin)
#   L1_RPC_URL             optional L1 RPC (default: http://localhost:8545)
#   AZTEC_NODE_URL         optional Aztec node RPC (default: http://localhost:8080)
#   RELAYER_WORKDIR        optional override for the runtime copy location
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
BUILD_TEST_SIGNER=0
while [[ "${1:-}" == "--rebuild" || "${1:-}" == "--build-only" || "${1:-}" == "--build-test-signer" ]]; do
  [[ "$1" == "--rebuild" ]] && REBUILD=1
  [[ "$1" == "--build-only" ]] && BUILD_ONLY=1
  [[ "$1" == "--build-test-signer" ]] && BUILD_TEST_SIGNER=1
  shift
done

# run.sh owns the state DB and the submission mode, so a dry run cannot write the real state DB and a
# real run cannot turn dry.
DRY="${OXIDE_RELAYER_DRY:-0}"
for arg in "$@"; do
  case "$arg" in
    --state | --state=* | --disable-submission | --disable-submission=*)
      echo "ERROR: run.sh sets ${arg%%=*} itself; OXIDE_RELAYER_DRY=1 (pnpm start:dry) runs dry" >&2
      exit 1
      ;;
  esac
done
if [[ "$DRY" != "1" && -n "${DISABLE_SUBMISSION:-}" ]]; then
  echo "ERROR: DISABLE_SUBMISSION is set; OXIDE_RELAYER_DRY=1 (pnpm start:dry) runs dry" >&2
  exit 1
fi

if [[ "$BUILD_ONLY" == "0" && "$DRY" != "1" ]]; then
  : "${L1_PRIVATE_KEY:?set L1_PRIVATE_KEY (a dry run, OXIDE_RELAYER_DRY=1, needs none)}"
fi

[[ -f "$RESOLVER_PINNED_JSON" && -f "$RESOLVER_PINNED_VK" ]] || {
  echo "ERROR: resolver_circuit pinned artifacts not found. Run packages/tooling/sandbox-env/scripts/build-oxide-resolver-circuit.sh first." >&2
  exit 1
}

if [[ ! -f "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" || "$REBUILD" == "1" || "$(cat "$STAMP" 2>/dev/null)" != "$VENDOR_SHA" || ! -f "$RUNTIME_RESOLVER_PINNED_JSON" || ! -f "$RUNTIME_RESOLVER_PINNED_VK" ]]; then
  echo "== building relayer runtime copy in $WORKDIR (vendor $VENDOR_SHA) =="
  mkdir -p "$WORKDIR"
  rsync -a --delete --exclude node_modules --exclude dest "$VENDOR/yarn-project" "$WORKDIR/"
  # noir artifacts the yarn build's codegen steps read (built in-tree by
  # `pnpm build-contracts`; the refund-circuit JSONs are the checked-in stubs).
  for pkg in oxide_token_contract broadcaster_contract; do
    mkdir -p "$WORKDIR/noir-projects/$pkg/target"
    cp "$REPO_ROOT/packages/contracts/src/artifacts/target/$pkg/"*.json "$WORKDIR/noir-projects/$pkg/target/"
  done
  # @oxide/noir-contracts.js also binds oxide's test contracts, which the wallet does not bundle;
  # the vendor tree compiles them (packages/tooling/sandbox-env/scripts/dev-env/sandbox-up.sh runs
  # that bootstrap).
  for pkg in passkey_test_account_contract:PasskeyTestAccount name_notification_test_contract:NameNotificationTest; do
    dir="${pkg%%:*}"
    target="$VENDOR/noir-projects/$dir/target"
    [[ -f "$target/$dir-${pkg##*:}.json" ]] || {
      echo "ERROR: $target has no compiled artifact. Run: (cd $VENDOR/noir-projects && ./bootstrap.sh $dir)" >&2
      exit 1
    }
    mkdir -p "$WORKDIR/noir-projects/$dir"
    rsync -a "$target" "$WORKDIR/noir-projects/$dir/"
  done
  rsync -a "$VENDOR/noir-projects/frozen_deposits_refund" "$VENDOR/noir-projects/frozen_notes_refund" \
    "$VENDOR/noir-projects/unprocessed_deposit_refund" "$WORKDIR/noir-projects/"
  mkdir -p "$WORKDIR/noir-projects/resolver_circuit/pinned"
  cp "$RESOLVER_PINNED_JSON" "$WORKDIR/noir-projects/resolver_circuit/pinned/"
  cp "$RESOLVER_PINNED_VK" "$WORKDIR/noir-projects/resolver_circuit/pinned/"
  (cd "$WORKDIR/yarn-project" && yarn install --immutable && yarn workspaces foreach -Rpt --from @oxide/oxide-relayer run build)
  echo "$VENDOR_SHA" > "$STAMP"
fi

if [[ "$BUILD_ONLY" == "1" ]]; then
  # front-core's metadata-migration e2e worker builds its withdrawal signer in this module realm.
  if [[ "$BUILD_TEST_SIGNER" == "1" ]]; then
    (cd "$WORKDIR/yarn-project" && yarn workspace @oxide/tee-enclave build)
  fi
  echo "== build complete: $WORKDIR/yarn-project/oxide-relayer/dest =="
  exit 0
fi

# Required to run (not to --build-only); a missing manifest or pin fails loudly here, not mid-run.
ENV_REGISTRY_URL="${OXIDE_ENV_REGISTRY_URL:?set OXIDE_ENV_REGISTRY_URL, written to .env.sandbox by deploySandboxOxide.ts}"
PORTAL="${OXIDE_PORTAL:?set OXIDE_PORTAL, written to .env.sandbox by deploySandboxOxide.ts}"
# The relayer's state DB is deployment-scoped: it refuses to reuse one deployment's
# DB for another. Namespace the sqlite file by l2Token fingerprint — the manifest name is
# stable across redeploys at the same URL (always "sandbox" locally), and the portal is
# no better (CREATE-deterministic on a fresh anvil: same deployer key and nonces
# reproduce the same address). l2Token is the key the relayer's own
# "state database deployment mismatch" guard compares, and it varies per deployment. The
# `{portal}` placeholder in the path is the relayer's own: it substitutes each deployment's
# portal when a rolled manifest holds several, one DB per portal.
L2_TOKEN="$(node -e '
fetch(process.argv[1]).then(r => r.json()).then(m => {
  const pin = process.argv[2].toLowerCase()
  const c = (m.deployments ?? [])
    .flatMap(d => (d.bridges ?? [d]).map(b => ({ ...d, ...b })))
    .find(d => String(d.portal).toLowerCase() === pin)
  if (!c) throw new Error("no deployment " + process.argv[2] + " in the manifest")
  if (!c.l2Token) throw new Error("deployment " + process.argv[2] + " has no l2Token")
  console.log(c.l2Token)
})' "$ENV_REGISTRY_URL" "$PORTAL")"
# Tag on l2Token (the relayer adds the portal): keying on the manifest basename would fork the DB when the same
# deployment is later served from a different file (e.g. a roll moves it into the historic
# manifest), losing the relayer's prior discoveries for that deployment.
DEPLOYMENT_TAG="$(echo "$L2_TOKEN" | cut -c3-10 | tr '[:upper:]' '[:lower:]')"
echo "== manifest: $ENV_REGISTRY_URL (portal $PORTAL) =="
echo "== state db tag: $DEPLOYMENT_TAG =="

# The sandbox deploys the manifest entry's subsidy contracts unfunded, so --allow-unprofitable
# lets the relayer sweep deposits and release withdrawals at its own gas cost.
#
# The flag also removes the floor for l1-operations, and there it is currently HARMFUL: the
# submitter accepts a zero-payout quote, so it fires the escrow `deploy` while the withdrawal is
# still in flight. That call is a balance-gated no-op, mines successfully, and the operation is
# marked `executed` for good — so the swap never runs once the funds land. The fix is upstream (defer
# a zero-payout operation under every policy); until the pin carries it, complete a sandbox swap by
# calling SwapEscrowFactory.deploy yourself. Without the flag, the relayer prices each operation off
# the ETH/USD stub deploySandboxOxide.ts etches at the mainnet feed address. That stub answers $1
# while the swap escrow's own feed answers $3,000, so align the two before such a run.
#
# l1-operations is the only mode the sandbox needs; it requires a registered enclave.
MODES="${OXIDE_RELAYER_MODES:-l1-operations}"
# A withdrawal takes three poll cycles (discover, release, run the escrow); upstream's 10s default
# spends most of a sandbox withdrawal waiting between them.
ARGS=(run
  --deployment-env-manifest "$ENV_REGISTRY_URL" --portal "$PORTAL"
  --read-l1-rpc "${L1_RPC_URL:-http://localhost:8545}"
  --aztec-node "${AZTEC_NODE_URL:-http://localhost:8080}"
  --modes "$MODES"
  --l1-operations-poll-interval-ms "${OXIDE_RELAYER_L1_OPERATIONS_POLL_INTERVAL_MS:-1000}"
  --allow-unprofitable "${OXIDE_RELAYER_ALLOW_UNPROFITABLE:-true}")
# {portal} is resolved per deployment by the relayer: one manifest can serve several (a roll
# appends the new portal beside the retired ones), and it refuses to let them share a database.
# The l2Token tag still scopes the whole set to one anvil run.
STATE="$WORKDIR/oxide-relayer.$DEPLOYMENT_TAG.{portal}.sqlite3"
if [[ -n "${L1_PRIVATE_KEY:-}" ]]; then
  ARGS+=(--signer env --private-key-env L1_PRIVATE_KEY)
fi
if [[ "$DRY" == "1" ]]; then
  STATE="${STATE%.sqlite3}.dry.sqlite3"
  # sandbox-up.sh's SDN fixture, so a dry run from a fresh shell does not download the live list.
  export OXIDE_RELAYER_SDN_URL="${OXIDE_RELAYER_SDN_URL:-http://127.0.0.1:5097/SDN.XML}"
  ARGS+=(--disable-submission true)
fi
ARGS+=(--state "$STATE")

exec node "$WORKDIR/yarn-project/oxide-relayer/dest/bin/oxide-relayer.js" "${ARGS[@]}" "$@"
