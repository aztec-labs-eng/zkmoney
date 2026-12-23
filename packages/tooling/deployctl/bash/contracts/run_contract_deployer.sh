#!/usr/bin/env bash
# Deploy a target's contracts into a deployment slot: resolve the slot, load the deploy secrets
# from SSM straight into the process environment (never printed), restore the bridge-claim resume
# state from S3, run the l2-contracts-deployer CLI (declarative, idempotent — the on-chain inventory
# decides what deploys), then persist the resume state. compose_contracts_slice.sh composes the
# envelope this deploy emits into the profile.
#
# One credential set must outlive the whole sequence — the staging deploy role's session is 2h for
# exactly this reason. Splitting it across jobs is what used to strand a deploy mid-way.
#
# Usage: run_contract_deployer.sh <target> [--slot <version>] [--dry-run | --plan]
#        --plan resolves every address and writes the envelope without funding or sending; it
#        neither restores nor persists the resume state
#        run_contract_deployer.sh <target> --preflight   resolve facts, slot, deploy params, the
#        target's ClaimFPC inputs and the oxide manifest's accountFactory, then stop — proves the
#        deploy CAN start before anything upstream mutates (`deployctl deploy`'s gate)
#
# The deploy CLI also inherits the profile handoff, set by `deployctl deploy`:
#   MANIFEST_SLICE_PATH   absolute path for the deployment manifest's contracts envelope
#   DEPLOY_SOURCE_COMMIT  commit the profile entry is keyed by
# They are a pair; without them the deploy is chain-only (no envelope is written).

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYCTL="$(cd "${HERE}/../.." && pwd)"
cd "${DEPLOYCTL}/../../.."

TARGET="${1:?target required}"
shift
slot="" dry_run=false plan=false preflight=false
while [ $# -gt 0 ]; do
  case "$1" in
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --plan) plan=true; shift ;;
    --preflight) preflight=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

source "${DEPLOYCTL}/bash/lib/target_common.sh"
load_target_env "${TARGET}"
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
NETWORK="$(jq -r .network "${TARGET_FILE}")"
# ClaimFPC's one-shot configure binds both, and neither has a default: a target without one fails
# here, before --preflight returns. deploy.ts checks the values further.
CLAIM_FPC_NAME_PORTAL_RECIPIENT="$(jq -r '.claimFpcNamePortalRecipient // empty' "${TARGET_FILE}")"
CLAIM_FPC_MIGRATION_CLAIM_DEADLINE="$(jq -r '.claimFpcMigrationClaimDeadline // empty' "${TARGET_FILE}")"
[[ "${CLAIM_FPC_NAME_PORTAL_RECIPIENT}" =~ ^0x[0-9a-fA-F]{64}$ ]] ||
  { echo "target ${TARGET} needs claimFpcNamePortalRecipient, the 32-byte L2 address its NamePortal's attestations name (targets/README.md): ClaimFPC's config has no default for it" >&2; exit 1; }
[[ "${CLAIM_FPC_MIGRATION_CLAIM_DEADLINE}" =~ ^[1-9][0-9]*$ ]] ||
  { echo "target ${TARGET} needs claimFpcMigrationClaimDeadline, an L1 timestamp in seconds (targets/README.md): ClaimFPC's config has no default for it" >&2; exit 1; }
export CLAIM_FPC_NAME_PORTAL_RECIPIENT CLAIM_FPC_MIGRATION_CLAIM_DEADLINE
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run packages/contracts/scripts/build_contracts.sh first" >&2; exit 1; }

# deploy.ts imports the dist-only service-runtime package before it reads any deploy configuration.
# Build it here so both CI and direct deployctl calls work from a clean checkout.
pnpm --filter @obsidion/service-runtime build

# The deploy-state bucket holds only the bridge-claim resume state; no CDN serves it, and object
# reads stay in-account. A plan never touches it, so it also runs before the tier's first apply.
if [ "${plan}" != true ]; then
  { read -r STATE_BUCKET; } < <(
    "${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" deploy/state-bucket
  )
fi

# KMS-key tiers: the domainOwner key ARN fact lets deploy.ts fetch the ClaimFPC pubkey from the
# live signing key (GetPublicKey) instead of a seeded pin. Raw-key tiers publish NONE and hand
# deploy.ts the raw key, which yields the pubkey.
DOMAIN_OWNER_KMS_KEY_ARN="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" -o "${TARGET}" services/account-service/domain-owner-key-arn)"
DOMAIN_OWNER_RAW_PARAM=""
if [ "${DOMAIN_OWNER_KMS_KEY_ARN}" = "NONE" ]; then
  DOMAIN_OWNER_RAW_PARAM="${SSM_PREFIX}/account-service/ OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY"
else
  export CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN="${DOMAIN_OWNER_KMS_KEY_ARN}"
fi

# Empty override = the checkout's CONTRACT_SERVICE_VERSION, which is what clients compile in.
SLOT="$("${DEPLOYCTL}/bash/shared/resolve_contract_slot.sh" "${slot}")"

# Deploy secrets: SSM → this process's environment, via fetch_deploy_params.sh writing a private temp
# file that is parsed (not sourced) and deleted. Values are never echoed. CLAIM_FPC_PASSWORD is
# required: every run walks the full step graph, ClaimFPC included. The tier's one L1 RPC / node URL
# is aliased onto both per-network env slots deploy.ts reads — the unused network's slot is inert.
env_file="$(mktemp)"
GITHUB_ENV="${env_file}" SSM_REGION="${AWS_REGION}" PARAMS="
  ${SSM_PREFIX}/deploy/ ADMIN_SECRET_KEY
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_TESTNET
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_MAINNET
  ${SSM_PREFIX}/common/ AZTEC_NODE_URL NODE_URL_TESTNET
  ${SSM_PREFIX}/common/ AZTEC_NODE_URL NODE_URL_MAINNET
  ${SSM_PREFIX}/deploy/ FPC_PASSWORD
  ${SSM_PREFIX}/deploy/ L1_PRIVATE_KEY
  ${SSM_PREFIX}/deploy/ GOOGLE_CLIENT_ID
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_PASSWORD
  ${DOMAIN_OWNER_RAW_PARAM}
" OPTIONAL_PARAMS="
  ${SSM_PREFIX}/deploy/ AZTEC_NODE_API_KEY | a gateway-fronted node rejects every deploy call with 403
" "${HERE}/fetch_deploy_params.sh"
while IFS= read -r kv; do
  [ -n "${kv}" ] && export "${kv?}"
done < "${env_file}"
rm -f "${env_file}"

# The account factory is oxide's on every network and ClaimFPC binds it immutably, so a manifest
# without one fails HERE — before --preflight returns, i.e. before `deployctl deploy` mutates
# anything. Mainnet publishes a zero placeholder until oxide ships their ERC-4337 stack there.
# Keyed on the network, not env presence: on a remote-manifest tier a missing OXIDE_MANIFEST_URL
# must fail the gate loudly, never skip it. Sandbox generates its manifest locally at deploy time.
[ "${NETWORK}" = sandbox ] || "${HERE}/check_manifest_factory.sh"

[ "${preflight}" != true ] ||
  { echo "contracts preflight ok (slot ${SLOT}, deploy params present)"; exit 0; }

# A bridge claim lives off-chain between "bridged on L1" and "claimed on L2"; losing these files
# between runs strands the bridged funds. Everything else re-derives from the chain. Two files, two
# bridging paths: the framework's graph funding (state.json) and the PasswordFPC bootstrap
# (passwordFpcBootstrap.json), which holds either a pre-send marker or, once the deposit has mined,
# the claim record carrying the secret.
STATE_DIR="packages/tooling/l2-contracts-deployer/.deploy-state/${NETWORK}"
STATE_FILES=(state.json passwordFpcBootstrap.json)
STATE_PREFIX="${NETWORK}"
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  STATE_PREFIX="${TARGET_PROFILE_PREFIX}/${MANIFEST_AZTEC_VERSION}/${OXIDE_PORTAL}/${NETWORK}"
  STATE_DIR="packages/tooling/l2-contracts-deployer/.deploy-state/${STATE_PREFIX}"
fi
if [ "${dry_run}" != true ] && [ "${plan}" != true ]; then
  mkdir -p "${STATE_DIR}"
  # `s3 cp` HeadObjects first, and a missing BUCKET is the same 404 as a missing key — assert the
  # bucket so only a genuinely absent key can read as a fresh tier.
  aws s3api head-bucket --bucket "${STATE_BUCKET}" >/dev/null ||
    { echo "Deploy-state bucket s3://${STATE_BUCKET} is unreadable — iac/zkmoney-app not applied?" >&2; exit 1; }
  for f in "${STATE_FILES[@]}"; do
    key="${STATE_PREFIX}/${f}"
    # Only a confirmed absence may continue. Treating a 403, an expired credential or a transient
    # 5xx as "no object" would let the run bridge again while the real claim secret sits in S3.
    err="$(aws s3 cp "s3://${STATE_BUCKET}/${key}" "${STATE_DIR}/${f}" 2>&1)" && {
      echo "Restored ${f} for ${NETWORK}"
      continue
    }
    case "${err}" in
      *NoSuchKey*|*"Not Found"*|*404*) echo "No stored ${f} for ${NETWORK} yet" ;;
      *) echo "Cannot read s3://${STATE_BUCKET}/${key}: ${err}" >&2; exit 1 ;;
    esac
  done
fi

args=(--network "${NETWORK}" --version "${SLOT}")
[ -z "${NODE_URL:-}" ] || args+=(--nodeUrl "${NODE_URL}")
[ "${dry_run}" != true ] || args+=(--dryRun)
[ "${plan}" != true ] || args+=(--plan)

status=0
(cd packages/tooling/l2-contracts-deployer && pnpm exec tsx scripts/deploy.ts "${args[@]}") || status=$?

if [ "${dry_run}" = true ] || [ "${plan}" = true ]; then
  exit "${status}"
fi

# Persist the resume state even on failure so a re-run resumes — especially on failure, since that
# is exactly when a bridged-but-unclaimed deposit exists.
for f in "${STATE_FILES[@]}"; do
  key="${STATE_PREFIX}/${f}"
  if [ -f "${STATE_DIR}/${f}" ]; then
    aws s3 cp "${STATE_DIR}/${f}" "s3://${STATE_BUCKET}/${key}" \
      --content-type application/json --cache-control "no-store"
  fi
done
exit "${status}"
