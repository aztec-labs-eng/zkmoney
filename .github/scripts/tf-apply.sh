#!/usr/bin/env bash
# Re-plan the root this job is named for and apply that exact plan atomically — any PR comment
# was only ever an advisory preview against the pre-merge tree. PLAN_ONLY=true stops before
# the apply.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <job-id>

set -euo pipefail

ROOT="$("$(dirname "$0")/tf-root.sh" "${1:?job id required}")"
cd "${ROOT}"

terraform init -input=false
terraform plan -input=false -lock-timeout=120s -out=tfplan

if [ "${PLAN_ONLY:-}" = true ]; then
  echo "### 📋 \`${ROOT}\` planned only (plan_only=true)" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s tfplan
echo "### ✅ \`${ROOT}\` applied" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
