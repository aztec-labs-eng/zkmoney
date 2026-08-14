#!/usr/bin/env bash
# Re-plan the root this job is named for and apply that exact plan atomically — any PR comment
# was only ever an advisory preview against the pre-merge tree. PLAN_ONLY=true stops before
# the apply.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <job-id>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$("${HERE}/tf-root.sh" "${1:?job id required}")"
ENV="$("${HERE}/tf-root.sh" -e "$1")"
KEY="$("${HERE}/tf-root.sh" -k "$1")"
cd "${ROOT}"

init_args=(-input=false)
plan_args=(-input=false -lock-timeout=120s)
if [ -n "${ENV}" ]; then
  # A flagged root's backend is partial: bucket per tier, state key per root+tier (tf-root.sh -k).
  init_args+=(
    -backend-config="bucket=obsidion-tfstate-${ENV}"
    -backend-config="key=${KEY}"
  )
  plan_args+=(-var "environment=${ENV}")
fi

terraform init "${init_args[@]}"
terraform plan "${plan_args[@]}" -out=tfplan

if [ "${PLAN_ONLY:-}" = true ]; then
  echo "### 📋 \`${ROOT}\`${ENV:+ (${ENV})} planned only (plan_only=true)" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s tfplan
echo "### ✅ \`${ROOT}\`${ENV:+ (${ENV})} applied" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
