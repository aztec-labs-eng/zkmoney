#!/usr/bin/env bash
# Re-plan one iac root for one tier, render that plan into the step summary, and apply the exact
# plan atomically — any PR comment was only ever an advisory preview against the pre-merge tree.
# PLAN_ONLY=true stops before the apply.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <zkmoney-app> <dev|staging|prod>

set -euo pipefail

# Pins every init below to the committed .terraform.lock.hcl, including any added later.
export TF_CLI_ARGS_init=-lockfile=readonly

ROOT="${1:?root required}"
ENV="${2:?environment required}"
source "$(dirname "${BASH_SOURCE[0]}")/target-env.sh" "${ENV}"
ENV="${TARGET_ENVIRONMENT}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

# State keys predate the roots being applied together, so each keeps its own (same mapping as
# tf-plan.sh and iac/scripts/tf.sh).
case "${ROOT}" in
  zkmoney-app) KEY="iac/envs/${ENV}/app/terraform.tfstate" ;;
  *) echo "unknown root: ${ROOT} (zkmoney-app)" >&2; exit 1 ;;
esac
case "${ENV}" in
  dev) BUCKET="zkmoney-tfstate-dev" ;;
  staging|prod) BUCKET="obsidion-tfstate-${ENV}" ;;
  playground) BUCKET="$(jq -r .stateBucket "${TARGET_FILE}")" ;;
  *) echo "unknown environment: ${ENV} (dev|staging|prod)" >&2; exit 1 ;;
esac

ROOT="$(jq -r .terraformRoot "${TARGET_FILE}")"
KEY="$(jq -r .stateKey "${TARGET_FILE}")"
export TF_DATA_DIR="${PWD}/.deploy-state/terraform/${TARGET_PROFILE_PREFIX}"
export TF_VAR_deployment="${TARGET_DEPLOYMENT}"
export TF_VAR_service_domain="$(jq -r .domain "${TARGET_FILE}")"
export TF_VAR_enable_zkmoney_api="$(jq -r .zkmoneyApi "${TARGET_FILE}")"
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  export TF_VAR_profile_generation="${MANIFEST_AZTEC_VERSION}"
  export TF_VAR_aws_account_id="$(jq -r .awsAccountId "${TARGET_FILE}")"
  export TF_VAR_aws_region="${AWS_REGION}"
  export TF_VAR_deployment_listener_priority="$(jq -r .listenerPriority "${TARGET_FILE}")"
  task_error="$(mktemp)"
  if aws ecs describe-task-definition --region "${AWS_REGION}" \
    --task-definition "${TARGET_RESOURCE_PREFIX}-account-service" >/dev/null 2>"${task_error}"; then
    :
  elif grep -q 'Unable to describe task definition' "${task_error}"; then
    export TF_VAR_account_service_track_deployed_image=false
  else
    rm -f "${task_error}"
    echo "Cannot inspect the playground account-service task definition" >&2
    exit 1
  fi
  rm -f "${task_error}"
else
  unset TF_VAR_deployment
fi

ENVIRONMENT_ARGS=()
[ "${ENV}" = playground ] || ENVIRONMENT_ARGS=(-var "environment=${ENV}")
mkdir -p "${TF_DATA_DIR}"
cd "iac/${ROOT}"

# Every root's backend is partial; the bucket is per-account and the key per root.
terraform init \
  -input=false \
  -backend-config="bucket=${BUCKET}" \
  -backend-config="key=${KEY}"
terraform plan -input=false -lock-timeout=120s "${ENVIRONMENT_ARGS[@]}" -out="${TF_DATA_DIR}/tfplan"

terraform show -json "${TF_DATA_DIR}/tfplan" > "${TF_DATA_DIR}/plan.json"
terraform show -no-color "${TF_DATA_DIR}/tfplan" > "${TF_DATA_DIR}/plan.txt"
sel() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" "${TF_DATA_DIR}/plan.json"; }
replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' "${TF_DATA_DIR}/plan.json")
{
  echo "### Terraform plan — \`iac/${ROOT}\` (${ENV})"
  echo ""
  echo "🟢 create **$(sel '["create"]')** · 🟡 update **$(sel '["update"]')** · 🟠 replace **${replace}** · 🔴 destroy **$(sel '["delete"]')**"
  echo ""
  echo "| Action | Resource |"
  echo "|--------|----------|"
  jq -r '(.resource_changes // [])[]|select(.change.actions!=["no-op"] and .change.actions!=["read"])|"| \(.change.actions|join("+")) | `\(.address)` |"' "${TF_DATA_DIR}/plan.json"
  echo ""
  echo "<details><summary>Full plan output</summary>"
  echo ""
  echo '```'
  head -c 50000 "${TF_DATA_DIR}/plan.txt"
  echo '```'
  echo "</details>"
} >> "${SUMMARY}"

if [ "${PLAN_ONLY:-}" = true ]; then
  echo "### 📋 \`iac/${ROOT}\` (${ENV}) planned only (plan_only=true)" >> "${SUMMARY}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s "${TF_DATA_DIR}/tfplan"
echo "### ✅ \`iac/${ROOT}\` (${ENV}) applied" >> "${SUMMARY}"
