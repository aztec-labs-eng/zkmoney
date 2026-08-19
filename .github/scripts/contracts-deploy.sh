#!/usr/bin/env bash
# Deploy a target's contracts into a registry slot and publish the address ledger: resolve the
# slot, load the deploy secrets from SSM straight into the process environment (never printed),
# restore the slot's existing S3 objects (ledger + bridge-claim resume state), run the backend
# deploy CLI (declarative, idempotent — the on-chain inventory decides what deploys), then persist
# the ledger + state, flip latest.json, and invalidate the edge.
#
# One credential set must outlive the whole sequence — the staging deploy role's session is 2h for
# exactly this reason. Splitting it across jobs is what used to strand a deploy mid-way.
#
# Usage: contracts-deploy.sh <target> [--slot <version>] [--dry-run]
#        contracts-deploy.sh <target> --preflight   resolve facts, slot, and deploy params, then
#        stop — proves the deploy CAN start before anything upstream mutates (all deploy's gate)
#
# The deploy CLI also inherits the profile handoff, set by `deployctl all deploy`:
#   MANIFEST_SLICE_PATH   absolute path for the deployment manifest's contracts envelope
#   DEPLOY_SOURCE_COMMIT  commit the profile entry is keyed by
# They are a pair; without them the deploy is ledger-only.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
shift
slot="" dry_run=false preflight=false
while [ $# -gt 0 ]; do
  case "$1" in
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --preflight) preflight=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
NETWORK="$(jq -r .network "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

{ read -r REGISTRY_BUCKET; read -r DISTRIBUTION_ID; } < <(
  "${HERE}/read-ssm-facts.sh" "${TARGET}" \
    address-registry/bucket address-registry/distribution-id
)

# Empty override = the checkout's CONTRACT_SERVICE_VERSION, which is what clients compile in.
SLOT="$("${HERE}/resolve-contract-slot.sh" "${slot}")"

# Deploy secrets: SSM → this process's environment, via fetch-deploy-params.sh writing a private temp
# file that is parsed (not sourced) and deleted. Values are never echoed. The CLAIM_FPC_* pair is
# required: every run walks the full step graph, ClaimFPC included. The tier's one L1 RPC / node URL
# is aliased onto both per-network env slots deploy.ts reads — the unused network's slot is inert.
env_file="$(mktemp)"
# An absent optional param writes no assignment, so an inherited value would survive the fetch.
# The mainnet factory acknowledgement must come from SSM alone — drop it first, so what the block
# below reads is what the fetch (and nothing else) put there.
[ "${NETWORK}" != mainnet ] || unset OXIDE_ACCOUNT_FACTORY
GITHUB_ENV="${env_file}" SSM_REGION="${AWS_REGION}" PARAMS="
  ${SSM_PREFIX}/common/ ADMIN_SECRET_KEY
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_TESTNET
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_MAINNET
  ${SSM_PREFIX}/common/ AZTEC_NODE_URL NODE_URL_MAINNET
  ${SSM_PREFIX}/common/ FPC_PASSWORD
  ${SSM_PREFIX}/deploy/ L1_PRIVATE_KEY
  ${SSM_PREFIX}/deploy/ GOOGLE_CLIENT_ID
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_PASSWORD
" OPTIONAL_PARAMS="
  ${SSM_PREFIX}/common/ AZTEC_NODE_API_KEY | a gateway-fronted node rejects every deploy call with 403
  ${SSM_PREFIX}/account-service/ OXIDE_ACCOUNT_FACTORY | mainnet configuring runs refuse without EXPECT_MAINNET_FACTORY
  ${SSM_PREFIX}/deploy/ OXIDE_EXPECTED_GIT_SHA | mainnet manifest reads refuse without same-sha parity
" "${HERE}/fetch-deploy-params.sh"
while IFS= read -r kv; do
  [ -n "${kv}" ] && export "${kv?}"
done < "${env_file}"
rm -f "${env_file}"

# Mainnet has no baked oxide profile; pin the deploy's tuple to the stack the manifest records.
[ -z "${OXIDE_STACK:-}" ] || export OXIDE_VERSION="${OXIDE_VERSION:-${OXIDE_STACK}}"
# Factory provisioning is direct-CLI-only: this wrapper persists, publishes and flips latest.json
# on exit 0, which must never happen off the back of a freshly minted, unpropagated factory.
[ -z "${ALLOW_MAINNET_FACTORY_DEPLOY:-}" ] ||
  { echo "ALLOW_MAINNET_FACTORY_DEPLOY is set — factory provisioning runs through the direct CLI only (pnpm run:deploy:mainnet)" >&2; exit 1; }
# The factory acknowledgement IS the SSM value account-service deploys through — the deploy
# refuses to bind ClaimFPC unless the registry-recorded factory equals it. ClaimFPC's config is
# immutable, so an unseeded parameter fails the run rather than letting anything else vouch.
if [ "${NETWORK}" = mainnet ]; then
  [ -n "${OXIDE_ACCOUNT_FACTORY:-}" ] ||
    { echo "${SSM_PREFIX}/account-service/OXIDE_ACCOUNT_FACTORY is unseeded — the mainnet deploy has nothing to check the registry factory against" >&2; exit 1; }
  export EXPECT_MAINNET_FACTORY="${OXIDE_ACCOUNT_FACTORY}"
fi

[ "${preflight}" != true ] ||
  { echo "contracts preflight ok (slot ${SLOT}, deploy params present)"; exit 0; }

REGISTRY_FILE=packages/backend/address-registry/deployed-contracts.json
# A bridge claim lives off-chain between "bridged on L1" and "claimed on L2"; losing this file
# between runs strands the bridged funds. Everything else re-derives from the chain — except
# l1Addresses.mainnet.factory (plain CREATE): its recorded value is the deploy's idempotency
# input, and an unrecorded key aborts unarmed instead of redeploying (arming is direct-CLI-only).
STATE_FILE="packages/backend/address-registry/.deploy-state/${NETWORK}/state.json"
STATE_KEY="deploy-state/${NETWORK}.json"
if [ "${dry_run}" != true ]; then
  if aws s3 cp "s3://${REGISTRY_BUCKET}/addresses/${SLOT}.json" "${REGISTRY_FILE}" 2>/dev/null; then
    echo "Restored prior ledger for ${SLOT}"
  else
    echo "No prior object for ${SLOT} — starting from the committed registry"
  fi
  mkdir -p "$(dirname "${STATE_FILE}")"
  if aws s3 cp "s3://${REGISTRY_BUCKET}/${STATE_KEY}" "${STATE_FILE}" 2>/dev/null; then
    echo "Restored bridge-claim resume state for ${NETWORK}"
  fi
fi

args=(--network "${NETWORK}" --version "${SLOT}")
[ "${dry_run}" != true ] || args+=(--dryRun)

status=0
(cd packages/backend &&
  REGISTRY_S3_BUCKET="${REGISTRY_BUCKET}" \
  pnpm exec tsx scripts/deploy.ts "${args[@]}") || status=$?

if [ "${dry_run}" = true ]; then
  exit "${status}"
fi

# Persist the slot + resume state even on failure so a re-run resumes; latest.json flips only on
# success below. no-store stops CloudFront caching a partial.
if [ -f "${REGISTRY_FILE}" ]; then
  aws s3 cp "${REGISTRY_FILE}" "s3://${REGISTRY_BUCKET}/addresses/${SLOT}.json" \
    --content-type application/json --cache-control "no-store"
fi
if [ -f "${STATE_FILE}" ]; then
  aws s3 cp "${STATE_FILE}" "s3://${REGISTRY_BUCKET}/${STATE_KEY}" \
    --content-type application/json --cache-control "no-store"
fi
[ "${status}" -eq 0 ] || exit "${status}"

S3_BUCKET="${REGISTRY_BUCKET}" SLOT_VERSION="${SLOT}" "${HERE}/publish-contract-addresses.sh"
aws cloudfront create-invalidation --distribution-id "${DISTRIBUTION_ID}" --paths "/addresses/*"

echo "published contract registry slot ${SLOT} for ${TARGET}"
