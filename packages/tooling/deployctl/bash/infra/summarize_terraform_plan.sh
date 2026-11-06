#!/usr/bin/env bash
# Renders a saved terraform plan as markdown: change counts, the changed resources, and the full
# plan output folded. Runs in the initialized root; writes plan.json beside the plan.
#
# Usage: summarize_terraform_plan.sh <heading> <plan-file> <plan-output-file>

set -euo pipefail

heading="${1:?heading required}"
plan="${2:?plan file required}"
output="${3:?plan output file required}"
echo "### ${heading}"
echo ""
if [ -f "${plan}" ]; then
  json="$(dirname "${plan}")/plan.json"
  terraform show -json "${plan}" > "${json}"
  # `show -json` omits resource_changes entirely (not even `[]`) on a zero-change plan.
  count() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" "${json}"; }
  replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' "${json}")
  echo "🟢 create **$(count '["create"]')** · 🟡 update **$(count '["update"]')** · 🟠 replace **${replace}** · 🔴 destroy **$(count '["delete"]')**"
  echo ""
  echo "| Action | Resource |"
  echo "|--------|----------|"
  jq -r '(.resource_changes // [])[]|select(.change.actions!=["no-op"] and .change.actions!=["read"])|"| \(.change.actions|join("+")) | `\(.address)` |"' "${json}"
  echo ""
else
  echo "> ⚠️ plan did not produce a plan file — see the error below."
  echo ""
fi
echo "<details><summary>Full plan output</summary>"
echo ""
echo '```'
head -c 50000 "${output}"
echo '```'
echo "</details>"
