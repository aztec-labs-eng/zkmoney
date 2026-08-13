#!/usr/bin/env bash
# Deploy an environment's contracts into a registry slot and publish the address ledger: resolve the
# slot, load the deploy secrets from SSM straight into the process environment (never printed),
# restore the slot's S3 checkpoint, run the backend deploy CLI (idempotent, per contract), then
# persist the ledger, flip latest.json, invalidate the edge, and record what landed against this
# commit's release.
#
# One credential set must outlive the whole sequence — the staging deploy role's session is 2h for
# exactly this reason. Splitting it across jobs is what used to strand a deploy mid-way.
#
# Usage: contracts-deploy.sh <env> <full-source-commit> [--contracts <csv>] [--dry-run] [--force]
#
# The slot is not an argument: it is always the checkout's CONTRACT_SERVICE_VERSION, because that is
# the slot clients built from this commit read.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ENV_NAME="${1:?environment required}"
shift
SOURCE_COMMIT="${1:?full source commit required}"
shift
contracts="" dry_run=false force=false
while [ $# -gt 0 ]; do
  case "$1" in
    --contracts) contracts="${2:?--contracts needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --force) force=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

ENV_FILE="iac/deployment/envs/${ENV_NAME}.json"
[ -f "${ENV_FILE}" ] || { echo "unknown environment '${ENV_NAME}' (no ${ENV_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${ENV_FILE}")"
NETWORK="$(jq -r .network "${ENV_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${ENV_FILE}")"
export AWS_REGION

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

{ read -r REGISTRY_BUCKET; read -r DISTRIBUTION_ID; read -r TABLE; } < <(
  "${HERE}/read-ssm-facts.sh" "${ENV_NAME}" \
    address-registry/bucket address-registry/distribution-id deployments/table-name
)

SLOT="$("${HERE}/resolve-contract-slot.sh")"

# What to deploy comes from the release plan unless the caller narrowed it; either way it must be
# planned, so an unplanned contract fails before any key is loaded.
selection_args=(contract-selection --env "${ENV_NAME}" --table "${TABLE}" --source-commit "${SOURCE_COMMIT}")
[ -z "${contracts}" ] || selection_args+=(--contracts "${contracts}")
contracts="$(pnpm --silent --dir packages/backend/config-service release -- "${selection_args[@]}")"

# Deploy secrets: SSM → this process's environment, via fetch-deploy-params.sh writing a private temp
# file that is parsed (not sourced) and deleted. Values are never echoed.
env_file="$(mktemp)"
trap 'rm -f "${env_file}"' EXIT
GITHUB_ENV="${env_file}" SSM_REGION="${AWS_REGION}" PARAMS="
  ${SSM_PREFIX}/common/ ADMIN_SECRET_KEY
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_TESTNET
  ${SSM_PREFIX}/common/ FPC_PASSWORD
  ${SSM_PREFIX}/deploy/ L1_PRIVATE_KEY
  ${SSM_PREFIX}/deploy/ GOOGLE_CLIENT_ID
" OPTIONAL_PARAMS="
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_DOMAIN_OWNER_PUBKEY | a deploy scope that includes claimFpc will fail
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

# Persist the checkpoint even on failure so a re-run resumes; latest.json flips only on success
# below. no-store stops CloudFront caching a partial.
if [ -f "${REGISTRY_FILE}" ]; then
  aws s3 cp "${REGISTRY_FILE}" "s3://${REGISTRY_BUCKET}/addresses/${SLOT}.json" \
    --content-type application/json --cache-control "no-store"
fi
[ "${status}" -eq 0 ] || exit "${status}"

# Record the results BEFORE the public registry moves. Flipping latest.json first meant a failure
# here left the edge advertising addresses that no release record described — the registry ahead of
# the release, with nothing to reconcile from. Recording first makes the worst case a published
# release whose latest.json has not caught up, which a re-run finishes.
record_args=(record-contracts --env "${ENV_NAME}" --table "${TABLE}" --source-commit "${SOURCE_COMMIT}"
  --ledger "${REGISTRY_FILE}" --version "${SLOT}")
[ -z "${contracts}" ] || record_args+=(--contracts "${contracts}")
pnpm --dir packages/backend/config-service release -- "${record_args[@]}"

S3_BUCKET="${REGISTRY_BUCKET}" SLOT_VERSION="${SLOT}" "${HERE}/publish-contract-addresses.sh"

# The flip has already happened, so a dropped invalidation only means the edge serves a stale
# ledger until the TTL expires. Retry rather than failing the deploy over it.
for attempt in 1 2 3; do
  if aws cloudfront create-invalidation --distribution-id "${DISTRIBUTION_ID}" --paths "/addresses/*"; then
    break
  fi
  if [ "${attempt}" -eq 3 ]; then
    echo "::warning::CloudFront invalidation failed after ${attempt} attempts; the edge will catch up on TTL" >&2
  else
    sleep $((attempt * 5))
  fi
done
echo "contract results recorded — next: deployctl config reconcile --env ${ENV_NAME}"
