#!/usr/bin/env bash
# Runs the relayer (@obsidion/oxide-relayer, packages/backend/oxide-relayer) against the local SANDBOX only. It
# submits broadcast L1 operations, which release L2->L1 withdrawals through the portal, or through the stablecoin
# withdrawal subsidy to the portal. The resolver service sweeps SIPA deposits. This script is sandbox tooling and has
# no production path.
#
# Withdrawals ride --allow-unprofitable: the relayer EOA (a local anvil key)
# absorbs the finalization gas, so only the stablecoin withdrawal subsidy, which the
# sandbox deploy funds, pays the relayer.
#
# It runs the workspace package's build: run `pnpm build:backend` first. Its state databases live in ./state
# (gitignored).
#
# Usage:
#   ./run.sh [extra relayer args…]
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
#   RELAYER_STATE_DIR      optional override for the state database directory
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
RELAYER_BIN="$REPO_ROOT/packages/backend/oxide-relayer/dist/bin/oxide-relayer.js"
STATE_DIR="${RELAYER_STATE_DIR:-$SERVICE_DIR/state}"
[[ -f "$RELAYER_BIN" ]] || { echo "ERROR: $RELAYER_BIN is not built. Run: pnpm build:backend" >&2; exit 1; }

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

if [[ "$DRY" != "1" ]]; then
  : "${L1_PRIVATE_KEY:?set L1_PRIVATE_KEY (a dry run, OXIDE_RELAYER_DRY=1, needs none)}"
fi

# A missing manifest or pin fails loudly here, not mid-run.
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
ARGS=(run
  --deployment-env-manifest "$ENV_REGISTRY_URL" --portal "$PORTAL"
  --read-l1-rpc "${L1_RPC_URL:-http://localhost:8545}"
  --aztec-node "${AZTEC_NODE_URL:-http://localhost:8080}"
  --modes "$MODES"
  --allow-unprofitable "${OXIDE_RELAYER_ALLOW_UNPROFITABLE:-true}")
# {portal} is resolved per deployment by the relayer: one manifest can serve several (a roll
# appends the new portal beside the retired ones), and it refuses to let them share a database.
# The l2Token tag still scopes the whole set to one anvil run.
mkdir -p "$STATE_DIR"
STATE="$STATE_DIR/oxide-relayer.$DEPLOYMENT_TAG.{portal}.sqlite3"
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

exec node "$RELAYER_BIN" "${ARGS[@]}" "$@"
