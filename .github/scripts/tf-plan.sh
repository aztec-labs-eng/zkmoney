#!/usr/bin/env bash
# Plan one iac root for one tier, render the plan as markdown into the step summary, and upsert
# it as a PR comment — then exit with the plan's own status. The comment has to be posted even
# when the plan errored, which is why this does not `set -e`.
#
# Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo tf-plan.sh <zkmoney-app> <dev|staging|prod> <pr-number>

set -uo pipefail

# Pins every init below to the committed .terraform.lock.hcl, including any added later.
export TF_CLI_ARGS_init=-lockfile=readonly

ROOT="${1:?root required}"
ENV="${2:?environment required}"
source "$(dirname "${BASH_SOURCE[0]}")/target-env.sh" "${ENV}"
ENV="${TARGET_ENVIRONMENT}"
PR="${3:?pr number required}"
: "${GH_TOKEN:?GH_TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"
: "${GITHUB_STEP_SUMMARY:?GITHUB_STEP_SUMMARY not set — run inside GitHub Actions}"

# State keys predate the roots being planned together, so each keeps its own (same mapping as
# iac/scripts/tf.sh, which operators run).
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

# The marker is what makes the comment an upsert: a re-plan edits its own comment instead of
# stacking a new one on every push. One marker per root, so the two comments never overwrite
# each other.
MARKER="<!-- iac-plan:iac/${ROOT}:${TARGET_PROFILE_PREFIX} -->"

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
else
  unset TF_VAR_deployment
fi

ENVIRONMENT_ARGS=()
[ "${ENV}" = playground ] || ENVIRONMENT_ARGS=(-var "environment=${ENV}")
mkdir -p "${TF_DATA_DIR}"
cd "iac/${ROOT}" || exit 1

# Every root's backend is partial; the bucket is per-account and the key per root.
terraform init \
  -input=false \
  -backend-config="bucket=${BUCKET}" \
  -backend-config="key=${KEY}" &&
  terraform validate || exit 1

status=0
# PR plans are advisory and never applied; the deploy path replans with locking. Avoid taking a
# remote lock here because superseded CI runs are cancellable and can strand an S3 lock file.
terraform plan -input=false -lock=false -no-color "${ENVIRONMENT_ARGS[@]}" -out="${TF_DATA_DIR}/tfplan" 2>&1 |
  tee "${TF_DATA_DIR}/plan_output.txt" || status=$?

outcome=success
[ "${status}" -eq 0 ] || outcome=failure

{
  echo "### Terraform plan — \`iac/${ROOT}\` (${ENV}) — ${outcome}"
  echo ""
  if [ -f "${TF_DATA_DIR}/tfplan" ]; then
    terraform show -json "${TF_DATA_DIR}/tfplan" > "${TF_DATA_DIR}/plan.json"
    # `show -json` omits resource_changes entirely (not even `[]`) on a zero-change plan, so
    # `// []` covers more than a missing key on error.
    sel() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" "${TF_DATA_DIR}/plan.json"; }
    replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' "${TF_DATA_DIR}/plan.json")
    echo "🟢 create **$(sel '["create"]')** · 🟡 update **$(sel '["update"]')** · 🟠 replace **${replace}** · 🔴 destroy **$(sel '["delete"]')**"
    echo ""
    echo "| Action | Resource |"
    echo "|--------|----------|"
    jq -r '(.resource_changes // [])[]|select(.change.actions!=["no-op"] and .change.actions!=["read"])|"| \(.change.actions|join("+")) | `\(.address)` |"' "${TF_DATA_DIR}/plan.json"
    echo ""
  else
    echo "> ⚠️ plan did not produce a plan file — see the error below."
    echo ""
  fi
  echo "<details><summary>Full plan output</summary>"
  echo ""
  echo '```'
  head -c 50000 "${TF_DATA_DIR}/plan_output.txt"
  echo '```'
  echo "</details>"
} > "${TF_DATA_DIR}/plan-comment.md"

cat "${TF_DATA_DIR}/plan-comment.md" >> "${GITHUB_STEP_SUMMARY}"

BODY="${MARKER}
$(cat "${TF_DATA_DIR}/plan-comment.md")"
EXISTING_ID=$(gh api --paginate \
  "repos/${GITHUB_REPOSITORY}/issues/${PR}/comments" \
  --jq ".[] | select(.body != null and (.body | startswith(\"${MARKER}\"))) | .id" | head -1)

if [ -n "${EXISTING_ID}" ]; then
  gh api --method PATCH "repos/${GITHUB_REPOSITORY}/issues/comments/${EXISTING_ID}" \
    --field body="${BODY}" --silent
  echo "Updated plan comment ${EXISTING_ID} on PR #${PR}"
else
  gh api --method POST "repos/${GITHUB_REPOSITORY}/issues/${PR}/comments" \
    --field body="${BODY}" --silent
  echo "Posted plan comment on PR #${PR}"
fi

exit "${status}"
