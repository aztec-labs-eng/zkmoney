#!/usr/bin/env bash
# Plan iac/deployment for one tier and upsert the plan as a PR comment, then exit with the
# plan's own status — the comment has to be posted even when the plan errored, which is why
# this does not `set -e`.
#
# Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo tf-plan.sh <staging|prod> <pr-number>

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT=iac/deployment
ENV="${1:?environment required}"
PR="${2:?pr number required}"
: "${GH_TOKEN:?GH_TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"

# The root's backend is partial; each tier keeps its pre-consolidation state path.
init_args=(
  -input=false
  -backend-config="bucket=obsidion-tfstate-${ENV}"
  -backend-config="key=iac/envs/${ENV}/app/terraform.tfstate"
)
plan_args=(-input=false -lock-timeout=120s -no-color -var "environment=${ENV}")

(cd "${ROOT}" && terraform init "${init_args[@]}" && terraform validate) || exit 1

status=0
(cd "${ROOT}" && terraform plan "${plan_args[@]}" -out=tfplan 2>&1 |
  tee plan_output.txt) || status=$?

outcome=success
[ "${status}" -eq 0 ] || outcome=failure

(cd "${ROOT}" && "${HERE}/tf-plan-summary.sh" "${ROOT} (${ENV})" "${outcome}")
"${HERE}/tf-plan-comment.sh" "${ROOT}" "<!-- iac-plan:${ROOT} -->" "${PR}" "${GITHUB_REPOSITORY}"

exit "${status}"
