#!/usr/bin/env bash
# Re-plan iac/deployment for one tier, render that plan into the step summary, and apply the exact
# plan atomically — any PR comment was only ever an advisory preview against the pre-merge tree.
# PLAN_ONLY=true stops before the apply.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <staging|prod>

set -euo pipefail

ENV="${1:?environment required}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
cd iac/deployment

# The root's backend is partial; each tier keeps its pre-consolidation state path.
terraform init \
  -input=false \
  -backend-config="bucket=obsidion-tfstate-${ENV}" \
  -backend-config="key=iac/envs/${ENV}/app/terraform.tfstate"
terraform plan -input=false -lock-timeout=120s -var "environment=${ENV}" -out=tfplan

terraform show -json tfplan > plan.json
terraform show -no-color tfplan > plan.txt
sel() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" plan.json; }
replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' plan.json)
{
  echo "### Terraform plan — \`iac/deployment\` (${ENV})"
  echo ""
  echo "🟢 create **$(sel '["create"]')** · 🟡 update **$(sel '["update"]')** · 🟠 replace **${replace}** · 🔴 destroy **$(sel '["delete"]')**"
  echo ""
  echo "| Action | Resource |"
  echo "|--------|----------|"
  jq -r '(.resource_changes // [])[]|select(.change.actions!=["no-op"] and .change.actions!=["read"])|"| \(.change.actions|join("+")) | `\(.address)` |"' plan.json
  echo ""
  echo "<details><summary>Full plan output</summary>"
  echo ""
  echo '```'
  head -c 50000 plan.txt
  echo '```'
  echo "</details>"
} >> "${SUMMARY}"

if [ "${PLAN_ONLY:-}" = true ]; then
  echo "### 📋 \`iac/deployment\` (${ENV}) planned only (plan_only=true)" >> "${SUMMARY}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s tfplan
echo "### ✅ \`iac/deployment\` (${ENV}) applied" >> "${SUMMARY}"
