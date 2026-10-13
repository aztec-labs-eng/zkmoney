#!/usr/bin/env bash
# Plan one iac root for one tier, render the plan as markdown into the step summary, and upsert
# it as a PR comment — then exit with the plan's own status. The comment has to be posted even
# when the plan errored, which is why this does not `set -e`.
#
# Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo tf-plan.sh <zkmoney-app|launch-campaign> <dev|staging|prod> <pr-number>

set -uo pipefail

# Pins every init below to the committed .terraform.lock.hcl, including any added later.
export TF_CLI_ARGS_init=-lockfile=readonly

ROOT="${1:?root required}"
ENV="${2:?environment required}"
PR="${3:?pr number required}"
: "${GH_TOKEN:?GH_TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"
: "${GITHUB_STEP_SUMMARY:?GITHUB_STEP_SUMMARY not set — run inside GitHub Actions}"

# State keys predate the roots being planned together, so each keeps its own (same mapping as
# iac/scripts/tf.sh, which operators run).
case "${ROOT}" in
  zkmoney-app) KEY="iac/envs/${ENV}/app/terraform.tfstate" ;;
  launch-campaign) KEY="iac/envs/${ENV}/launch-campaign/terraform.tfstate" ;;
  *) echo "unknown root: ${ROOT} (zkmoney-app|launch-campaign)" >&2; exit 1 ;;
esac
case "${ENV}" in
  dev) BUCKET="zkmoney-tfstate-dev" ;;
  staging|prod) BUCKET="obsidion-tfstate-${ENV}" ;;
  *) echo "unknown environment: ${ENV} (dev|staging|prod)" >&2; exit 1 ;;
esac

# The campaign root hashes the Lambda ZIPs at plan time. Those functions ignore_changes on the zip
# attrs, so the bundles need only exist — a plan never reports their code either way, and building
# them here would add the whole workspace install to every iac pull request.
if [ "${ROOT}" = launch-campaign ]; then
  # shellcheck source=.github/scripts/campaign-lambda-placeholders.sh
  source "$(dirname "${BASH_SOURCE[0]}")/campaign-lambda-placeholders.sh"
  campaign_lambda_placeholders
fi

# The marker is what makes the comment an upsert: a re-plan edits its own comment instead of
# stacking a new one on every push. One marker per root, so the two comments never overwrite
# each other.
MARKER="<!-- iac-plan:iac/${ROOT} -->"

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
terraform plan -input=false -lock=false -no-color -var "environment=${ENV}" -out=tfplan 2>&1 |
  tee plan_output.txt || status=$?

outcome=success
[ "${status}" -eq 0 ] || outcome=failure

{
  echo "### Terraform plan — \`iac/${ROOT}\` (${ENV}) — ${outcome}"
  echo ""
  if [ -f tfplan ]; then
    terraform show -json tfplan > plan.json
    # `show -json` omits resource_changes entirely (not even `[]`) on a zero-change plan, so
    # `// []` covers more than a missing key on error.
    sel() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" plan.json; }
    replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' plan.json)
    echo "🟢 create **$(sel '["create"]')** · 🟡 update **$(sel '["update"]')** · 🟠 replace **${replace}** · 🔴 destroy **$(sel '["delete"]')**"
    echo ""
    echo "| Action | Resource |"
    echo "|--------|----------|"
    jq -r '(.resource_changes // [])[]|select(.change.actions!=["no-op"] and .change.actions!=["read"])|"| \(.change.actions|join("+")) | `\(.address)` |"' plan.json
    echo ""
  else
    echo "> ⚠️ plan did not produce a plan file — see the error below."
    echo ""
  fi
  echo "<details><summary>Full plan output</summary>"
  echo ""
  echo '```'
  head -c 50000 plan_output.txt
  echo '```'
  echo "</details>"
} > plan-comment.md

cat plan-comment.md >> "${GITHUB_STEP_SUMMARY}"

BODY="${MARKER}
$(cat plan-comment.md)"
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
