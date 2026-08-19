#!/usr/bin/env bash
# Re-plan iac/deployment for one tier and apply that exact plan atomically — any PR comment
# was only ever an advisory preview against the pre-merge tree. PLAN_ONLY=true stops before
# the apply.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <staging|prod>

set -euo pipefail

ENV="${1:?environment required}"
cd iac/deployment

# The root's backend is partial; each tier keeps its pre-consolidation state path.
terraform init \
  -input=false \
  -backend-config="bucket=obsidion-tfstate-${ENV}" \
  -backend-config="key=iac/envs/${ENV}/app/terraform.tfstate"
terraform plan -input=false -lock-timeout=120s -var "environment=${ENV}" -out=tfplan

if [ "${PLAN_ONLY:-}" = true ]; then
  echo "### 📋 \`iac/deployment\` (${ENV}) planned only (plan_only=true)" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s tfplan
echo "### ✅ \`iac/deployment\` (${ENV}) applied" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
