#!/usr/bin/env bash
# Deploy a target's contracts into a registry slot and publish the address ledger: resolve the
# slot, load the deploy secrets from SSM straight into the process environment (never printed),
# restore the slot's existing S3 object, run the backend deploy CLI (idempotent, per contract), then
# persist the ledger, flip latest.json, and invalidate the edge.
#
# One credential set must outlive the whole sequence — the staging deploy role's session is 2h for
# exactly this reason. Splitting it across jobs is what used to strand a deploy mid-way.
#
# Usage: contracts-deploy.sh <target> [--contracts <csv>] [--slot <version>]
#        [--dry-run] [--force]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
shift
contracts="" slot="" dry_run=false force=false
while [ $# -gt 0 ]; do
  case "$1" in
    --contracts) contracts="${2:?--contracts needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --force) force=true; shift ;;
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
# file that is parsed (not sourced) and deleted. Values are never echoed.
env_file="$(mktemp)"
GITHUB_ENV="${env_file}" SSM_REGION="${AWS_REGION}" PARAMS="
  ${SSM_PREFIX}/common/ ADMIN_SECRET_KEY
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_TESTNET
  ${SSM_PREFIX}/common/ FPC_PASSWORD
  ${SSM_PREFIX}/deploy/ L1_PRIVATE_KEY
  ${SSM_PREFIX}/deploy/ GOOGLE_CLIENT_ID
" OPTIONAL_PARAMS="
  ${SSM_PREFIX}/common/ AZTEC_NODE_API_KEY | a gateway-fronted node rejects every deploy call with 403
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_DOMAIN_OWNER_PUBKEY | a deploy scope that includes claimFpc will fail
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_PASSWORD | a deploy scope that includes claimFpc will fail
" "${HERE}/fetch-deploy-params.sh"
while IFS= read -r kv; do
  [ -n "${kv}" ] && export "${kv?}"
done < "${env_file}"
rm -f "${env_file}"

REGISTRY_FILE=packages/backend/address-registry/deployed-contracts.json
if [ "${dry_run}" != true ]; then
  if aws s3 cp "s3://${REGISTRY_BUCKET}/addresses/${SLOT}.json" "${REGISTRY_FILE}" 2>/dev/null; then
    echo "Restored prior progress for ${SLOT}"
  else
    echo "No prior object for ${SLOT} — starting from the committed registry"
  fi
fi

args=(--network "${NETWORK}" --version "${SLOT}")
[ -z "${contracts}" ] || args+=(--includes "${contracts}")
[ "${dry_run}" != true ] || args+=(--dryRun)
[ "${force}" != true ] || args+=(--force)

status=0
(cd packages/backend &&
  NETWORK="${NETWORK}" USE_HARDCODED_ARTIFACT=true REGISTRY_S3_BUCKET="${REGISTRY_BUCKET}" \
  pnpm exec tsx scripts/deploy.ts "${args[@]}") || status=$?

if [ "${dry_run}" = true ]; then
  exit "${status}"
fi

# Persist the slot even on failure so a re-run resumes; latest.json flips only on success
# below. no-store stops CloudFront caching a partial.
if [ -f "${REGISTRY_FILE}" ]; then
  aws s3 cp "${REGISTRY_FILE}" "s3://${REGISTRY_BUCKET}/addresses/${SLOT}.json" \
    --content-type application/json --cache-control "no-store"
fi
[ "${status}" -eq 0 ] || exit "${status}"

S3_BUCKET="${REGISTRY_BUCKET}" SLOT_VERSION="${SLOT}" "${HERE}/publish-contract-addresses.sh"
aws cloudfront create-invalidation --distribution-id "${DISTRIBUTION_ID}" --paths "/addresses/*"

echo "published contract registry slot ${SLOT} for ${TARGET}"
