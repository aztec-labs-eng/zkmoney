#!/usr/bin/env bash
# Render a Terraform plan as the markdown tf-plan-comment.sh posts, and mirror it into
# the step summary. Runs inside the plan's root directory, against the tfplan and
# plan_output.txt the plan step left there.
#
# Usage (working-directory: <root>): tf-plan-summary.sh <root-label> <plan-outcome>

set -euo pipefail

LABEL="${1:?root label argument required}"
OUTCOME="${2:?plan outcome argument required}"

{
  echo "### Terraform plan — \`${LABEL}\` (${OUTCOME})"
  echo ""
  if [ -f tfplan ]; then
    terraform show -json tfplan > plan.json
    # `show -json` omits resource_changes entirely (not even `[]`) on a zero-change
    # plan, so `// []` covers more than a missing key on error.
    sel() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" plan.json; }
    create=$(sel '["create"]'); update=$(sel '["update"]'); destroy=$(sel '["delete"]')
    replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' plan.json)
    echo "🟢 create **${create}** · 🟡 update **${update}** · 🟠 replace **${replace}** · 🔴 destroy **${destroy}**"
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

cat plan-comment.md >> "${GITHUB_STEP_SUMMARY:?GITHUB_STEP_SUMMARY not set — run inside GitHub Actions}"
