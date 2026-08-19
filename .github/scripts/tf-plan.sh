#!/usr/bin/env bash
# Plan iac/deployment for one tier, render the plan as markdown into the step summary, and upsert
# it as a PR comment — then exit with the plan's own status. The comment has to be posted even
# when the plan errored, which is why this does not `set -e`.
#
# Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo tf-plan.sh <staging|prod> <pr-number>

set -uo pipefail

ENV="${1:?environment required}"
PR="${2:?pr number required}"
: "${GH_TOKEN:?GH_TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"
: "${GITHUB_STEP_SUMMARY:?GITHUB_STEP_SUMMARY not set — run inside GitHub Actions}"

# The marker is what makes the comment an upsert: a re-plan edits its own comment instead of
# stacking a new one on every push.
MARKER="<!-- iac-plan:iac/deployment -->"

cd iac/deployment

# The backend is partial; each tier keeps its pre-consolidation state path.
terraform init \
  -input=false \
  -backend-config="bucket=obsidion-tfstate-${ENV}" \
  -backend-config="key=iac/envs/${ENV}/app/terraform.tfstate" &&
  terraform validate || exit 1

status=0
terraform plan -input=false -lock-timeout=120s -no-color -var "environment=${ENV}" -out=tfplan 2>&1 |
  tee plan_output.txt || status=$?

outcome=success
[ "${status}" -eq 0 ] || outcome=failure

{
  echo "### Terraform plan — \`iac/deployment\` (${ENV}) — ${outcome}"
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
