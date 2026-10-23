#!/usr/bin/env bash
# Deploy a target's contracts into a deployment slot: resolve the slot, load the deploy secrets
# from SSM straight into the process environment (never printed), restore the bridge-claim resume
# state from S3, run the l2-contracts-deployer CLI (declarative, idempotent — the on-chain inventory
# decides what deploys), then persist the resume state. The profile publish is a separate
# publish-manifest.sh step composing the envelope this deploy emits.
#
# One credential set must outlive the whole sequence — the staging deploy role's session is 2h for
# exactly this reason. Splitting it across jobs is what used to strand a deploy mid-way.
#
# Usage: contracts-deploy.sh <target> [--slot <version>] [--dry-run]
#        contracts-deploy.sh <target> --preflight   resolve facts, slot, deploy params, and the
#        oxide manifest's accountFactory, then stop — proves the deploy CAN start before anything
#        upstream mutates (all deploy's gate)
#        contracts-deploy.sh <target> --fund [--recipient <l2 address>]... [--amount <fee juice>]
#                            [--threshold <fee juice>] [--slot <version>] [--dry-run]
#        top up the slot's FPCs (or the named ones) through the deployer's fund run instead of
#        walking the graph; same secrets, same resume state, no envelope
#
# The deploy CLI also inherits the profile handoff, set by `deployctl all deploy`:
#   MANIFEST_SLICE_PATH   absolute path for the deployment manifest's contracts envelope
#   DEPLOY_SOURCE_COMMIT  commit the profile entry is keyed by
# They are a pair; without them the deploy is chain-only (no envelope is written).

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
shift
slot="" dry_run=false preflight=false fund=false amount="" threshold=""
recipients=()
while [ $# -gt 0 ]; do
  case "$1" in
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --preflight) preflight=true; shift ;;
    --fund) fund=true; shift ;;
    --recipient) recipients+=("${2:?--recipient needs a value}"); shift 2 ;;
    --amount) amount="${2:?--amount needs a value}"; shift 2 ;;
    --threshold) threshold="${2:?--threshold needs a value}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done
if [ "${fund}" != true ] && { [ "${#recipients[@]}" -gt 0 ] || [ -n "${amount}${threshold}" ]; }; then
  echo "--recipient, --amount and --threshold apply to --fund only" >&2; exit 1
fi

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
NETWORK="$(jq -r .network "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

# deploy.ts imports the dist-only service-runtime package before it reads any deploy configuration.
# Build it here so both CI and direct deployctl calls work from a clean checkout.
pnpm --filter @obsidion/service-runtime build

# The deploy-state bucket holds only the bridge-claim resume state; no CDN serves it, and object
# reads stay in-account.
{ read -r STATE_BUCKET; } < <(
  "${HERE}/read-ssm-facts.sh" "${TARGET}" deploy/state-bucket
)

# KMS-key tiers: the domainOwner key ARN fact lets deploy.ts fetch the ClaimFPC pubkey from the
# live signing key (GetPublicKey) instead of a seeded pin. Raw-key tiers publish NONE and hand
# deploy.ts the raw key, which yields both the pubkey and the funder-beneficiary signer.
DOMAIN_OWNER_KMS_KEY_ARN="$("${HERE}/read-ssm-facts.sh" -o "${TARGET}" services/account-service/domain-owner-key-arn)"
DOMAIN_OWNER_RAW_PARAM=""
if [ "${DOMAIN_OWNER_KMS_KEY_ARN}" = "NONE" ]; then
  DOMAIN_OWNER_RAW_PARAM="${SSM_PREFIX}/account-service/ OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY"
else
  export CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN="${DOMAIN_OWNER_KMS_KEY_ARN}"
fi

# Empty override = the checkout's CONTRACT_SERVICE_VERSION, which is what clients compile in.
SLOT="$("${HERE}/resolve-contract-slot.sh" "${slot}")"

# Deploy secrets: SSM → this process's environment, via fetch-deploy-params.sh writing a private temp
# file that is parsed (not sourced) and deleted. Values are never echoed. CLAIM_FPC_PASSWORD is
# required: every deploy walks the full step graph, ClaimFPC included (the fund run leaves it
# unread). The tier's one L1 RPC / node URL is aliased onto both per-network env slots deploy.ts
# reads — the unused network's slot is inert.
env_file="$(mktemp)"
GITHUB_ENV="${env_file}" SSM_REGION="${AWS_REGION}" PARAMS="
  ${SSM_PREFIX}/deploy/ ADMIN_SECRET_KEY
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_TESTNET
  ${SSM_PREFIX}/common/ L1_RPC_URL L1_RPC_URL_MAINNET
  ${SSM_PREFIX}/common/ AZTEC_NODE_URL NODE_URL_MAINNET
  ${SSM_PREFIX}/deploy/ FPC_PASSWORD
  ${SSM_PREFIX}/deploy/ L1_PRIVATE_KEY
  ${SSM_PREFIX}/deploy/ GOOGLE_CLIENT_ID
  ${SSM_PREFIX}/deploy/ CLAIM_FPC_PASSWORD
  ${DOMAIN_OWNER_RAW_PARAM}
" OPTIONAL_PARAMS="
  ${SSM_PREFIX}/deploy/ AZTEC_NODE_API_KEY | a gateway-fronted node rejects every deploy call with 403
" "${HERE}/fetch-deploy-params.sh"
while IFS= read -r kv; do
  [ -n "${kv}" ] && export "${kv?}"
done < "${env_file}"
rm -f "${env_file}"

# The account factory is oxide's on every network and ClaimFPC binds it immutably, so a manifest
# without one fails HERE — before --preflight returns, i.e. before `deployctl all` mutates
# anything. Mainnet publishes a zero placeholder until oxide ships their ERC-4337 stack there.
# Keyed on the network, not env presence: on a remote-manifest tier a missing OXIDE_MANIFEST_URL
# must fail the gate loudly, never skip it. Sandbox generates its manifest locally at deploy time.
[ "${NETWORK}" = sandbox ] || "${HERE}/check-manifest-factory.sh"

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
if [ "${dry_run}" != true ]; then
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
[ "${dry_run}" != true ] || args+=(--dryRun)
script=scripts/deploy.ts
if [ "${fund}" = true ]; then
  script=scripts/fund.ts
  for r in ${recipients[@]+"${recipients[@]}"}; do args+=(--recipient "${r}"); done
  [ -z "${amount}" ] || args+=(--amount "${amount}")
  [ -z "${threshold}" ] || args+=(--threshold "${threshold}")
fi

status=0
(cd packages/tooling/l2-contracts-deployer && pnpm exec tsx "${script}" "${args[@]}") || status=$?

if [ "${dry_run}" = true ]; then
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
