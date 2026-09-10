#!/usr/bin/env bash
# Re-plan one iac root for one tier, render that plan into the step summary, and apply the exact
# plan atomically — any PR comment was only ever an advisory preview against the pre-merge tree.
# PLAN_ONLY=true stops before the apply.
#
# The campaign root hashes its Lambda ZIPs, so the caller must have built them for real: those
# functions ignore_changes on the zip attrs, but a create or a forced replacement still ships
# whatever is on disk. Never call this after campaign-lambda-placeholders.sh.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <deployment|launch-campaign> <dev|staging|prod>

set -euo pipefail

ROOT="${1:?root required}"
ENV="${2:?environment required}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

# State keys predate the roots being applied together, so each keeps its own (same mapping as
# tf-plan.sh and iac/scripts/tf.sh).
case "${ROOT}" in
  deployment) KEY="iac/envs/${ENV}/app/terraform.tfstate" ;;
  launch-campaign) KEY="iac/envs/${ENV}/launch-campaign/terraform.tfstate" ;;
  *) echo "unknown root: ${ROOT} (deployment|launch-campaign)" >&2; exit 1 ;;
esac

# The dev account's state bucket predates the obsidion- prefix, so the name is a mapping, not a
# derivation (same table as iac/scripts/tf.sh, which operators run).
case "${ENV}" in
  dev) BUCKET="zkmoney-tfstate-dev" ;;
  staging) BUCKET="obsidion-tfstate-staging" ;;
  prod) BUCKET="obsidion-tfstate-prod" ;;
  *) echo "unknown environment: ${ENV} (dev|staging|prod)" >&2; exit 1 ;;
esac

cd "iac/${ROOT}"

# Every root's backend is partial; the bucket is per-account and the key per root.
terraform init \
  -input=false \
  -backend-config="bucket=${BUCKET}" \
  -backend-config="key=${KEY}"
terraform plan -input=false -lock-timeout=120s -var "environment=${ENV}" -out=tfplan

terraform show -json tfplan > plan.json
terraform show -no-color tfplan > plan.txt
sel() { jq "[(.resource_changes // [])[]|select(.change.actions==$1)]|length" plan.json; }
replace=$(jq '[(.resource_changes // [])[]|select(.change.actions|(.==["delete","create"] or .==["create","delete"]))]|length' plan.json)
{
  echo "### Terraform plan — \`iac/${ROOT}\` (${ENV})"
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
  echo "### 📋 \`iac/${ROOT}\` (${ENV}) planned only (plan_only=true)" >> "${SUMMARY}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s tfplan
echo "### ✅ \`iac/${ROOT}\` (${ENV}) applied" >> "${SUMMARY}"
