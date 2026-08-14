#!/usr/bin/env bash
# Plan the root this job is named for and upsert the plan as a PR comment, then exit with the
# plan's own status — the comment has to be posted even when the plan errored, which is why
# this does not `set -e`.
#
# Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo tf-plan.sh <job-id> <pr-number>

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$("${HERE}/tf-root.sh" "${1:?job id required}")"
ENV="$("${HERE}/tf-root.sh" -e "$1")"
PR="${2:?pr number required}"
: "${GH_TOKEN:?GH_TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"

init_args=(-input=false)
plan_args=(-input=false -lock-timeout=120s -no-color)
if [ -n "${ENV}" ]; then
  # A flagged root's backend is partial: bucket per tier, state key per root+tier (tf-root.sh -k).
  init_args+=(
    -backend-config="bucket=obsidion-tfstate-${ENV}"
    -backend-config="key=$("${HERE}/tf-root.sh" -k "$1")"
  )
  plan_args+=(-var "environment=${ENV}")
fi

(cd "${ROOT}" && terraform init "${init_args[@]}" && terraform validate) || exit 1

status=0
(cd "${ROOT}" && terraform plan "${plan_args[@]}" -out=tfplan 2>&1 |
  tee plan_output.txt) || status=$?

outcome=success
[ "${status}" -eq 0 ] || outcome=failure

(cd "${ROOT}" && "${HERE}/tf-plan-summary.sh" "${ROOT}" "${outcome}")
"${HERE}/tf-plan-comment.sh" "${ROOT}" "<!-- iac-plan:${ROOT} -->" "${PR}" "${GITHUB_REPOSITORY}"

exit "${status}"
