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
#        contracts-deploy.sh <target> --preflight   resolve facts, slot, deploy params, and (on
#        mainnet) the factory resolution, then stop — proves the deploy CAN start before anything
#        upstream mutates (all deploy's gate)
#        contracts-deploy.sh <target> --provision-factory   mainnet-only, armed fresh-factory
#        provisioning: same credential prologue, then the resolver CLI in provision mode, then
#        exit — no deploy follows in this run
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
slot="" dry_run=false preflight=false provision_factory=false
while [ $# -gt 0 ]; do
  case "$1" in
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --preflight) preflight=true; shift ;;
    --provision-factory) provision_factory=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
NETWORK="$(jq -r .network "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

# Provision mode deploys one L1 contract and exits — it needs no Noir artifacts.
[ "${provision_factory}" = true ] || [ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

{ read -r REGISTRY_BUCKET; read -r DISTRIBUTION_ID; } < <(
  "${HERE}/read-ssm-facts.sh" "${TARGET}" \
    address-registry/bucket address-registry/distribution-id
)

# KMS-key tiers: the domainOwner key ARN fact lets deploy.ts fetch the ClaimFPC pubkey from the
# live signing key (GetPublicKey) instead of a seeded pin. NONE on raw-key tiers.
DOMAIN_OWNER_KMS_KEY_ARN="$("${HERE}/read-ssm-facts.sh" -o "${TARGET}" services/account-service/domain-owner-key-arn)"
[ "${DOMAIN_OWNER_KMS_KEY_ARN}" = "NONE" ] ||
  export CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN="${DOMAIN_OWNER_KMS_KEY_ARN}"

# Empty override = the checkout's CONTRACT_SERVICE_VERSION, which is what clients compile in.
SLOT="$("${HERE}/resolve-contract-slot.sh" "${slot}")"

# Deploy secrets: SSM → this process's environment, via fetch-deploy-params.sh writing a private temp
# file that is parsed (not sourced) and deleted. Values are never echoed. CLAIM_FPC_PASSWORD is
# required: every run walks the full step graph, ClaimFPC included. The tier's one L1 RPC / node URL
# is aliased onto both per-network env slots deploy.ts reads — the unused network's slot is inert.
env_file="$(mktemp)"
GITHUB_ENV="${env_file}" SSM_REGION="${AWS_REGION}" PARAMS="
  ${SSM_PREFIX}/common/ ADMIN_SECRET_KEY
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_TESTNET
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_MAINNET
  ${SSM_PREFIX}/common/ AZTEC_NODE_URL NODE_URL_MAINNET
  ${SSM_PREFIX}/common/ FPC_PASSWORD
  ${SSM_PREFIX}/deploy/ L1_PRIVATE_KEY
  ${SSM_PREFIX}/deploy/ GOOGLE_CLIENT_ID
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_PASSWORD
" OPTIONAL_PARAMS="
  ${SSM_PREFIX}/common/ AZTEC_NODE_API_KEY | a gateway-fronted node rejects every deploy call with 403
" "${HERE}/fetch-deploy-params.sh"
while IFS= read -r kv; do
  [ -n "${kv}" ] && export "${kv?}"
done < "${env_file}"
rm -f "${env_file}"

# Mainnet's account factory is ours — oxide's manifest publishes zero there — and ClaimFPC binds
# it IMMUTABLY, so it is resolved here, where the L1 creds and store facts live: the resolver CLI
# fetches the previous published profile over the deploy role, validates on-chain, and persists an
# identity-bound resolution the deploy consumes without re-deciding. It runs before --preflight
# returns, so a missing factory source fails the gate instead of stranding a half-deployed tier;
# the resolver logs the address plainly so the operator can read it back off the log.
[ "${provision_factory}" != true ] || [ "${NETWORK}" = mainnet ] ||
  { echo "--provision-factory is mainnet-only" >&2; exit 1; }
if [ "${NETWORK}" = mainnet ]; then
  export CONFIG_PROFILE_ID="${TARGET}-${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset — the factory resolver derives the profile id from it}"
  { read -r CONFIG_STORE_BUCKET; } < <(
    "${HERE}/read-ssm-facts.sh" "${TARGET}" config-service/bucket
  )
  export CONFIG_STORE_BUCKET
  if [ "${provision_factory}" = true ]; then
    (cd packages/backend && pnpm exec tsx scripts/resolveMainnetFactory.ts --mode provision)
    exit 0
  fi
  export FACTORY_RESOLUTION_PATH="${FACTORY_RESOLUTION_PATH:-${PWD}/packages/backend/address-registry/.deploy-state/${NETWORK}/factory-resolution.json}"
  r_args=(--mode resolve)
  [ "${dry_run}" != true ] || r_args+=(--dry-run)
  (cd packages/backend && pnpm exec tsx scripts/resolveMainnetFactory.ts "${r_args[@]}")
fi

# Mainnet has no baked oxide profile; pin the deploy's tuple to the stack the manifest records.
[ -z "${OXIDE_STACK:-}" ] || export OXIDE_VERSION="${OXIDE_VERSION:-${OXIDE_STACK}}"

[ "${preflight}" != true ] ||
  { echo "contracts preflight ok (slot ${SLOT}, deploy params present)"; exit 0; }

REGISTRY_FILE=packages/backend/address-registry/deployed-contracts.json
# A bridge claim lives off-chain between "bridged on L1" and "claimed on L2"; losing this file
# between runs strands the bridged funds. Everything else re-derives from the chain.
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
