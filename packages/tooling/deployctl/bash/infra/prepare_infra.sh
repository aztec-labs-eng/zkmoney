#!/usr/bin/env bash
# Plans the target's terraform root into the step summary (stdout outside CI), saving the plan for
# `infra deploy`. With --pr the plan is an advisory preview instead: it takes no state lock, is
# upserted as a comment on that pull request, and exits with the plan's own status.
#
# Usage: deployctl infra prepare --target <target> [--pr <number>]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"
source "${DEPLOYCTL}/bash/lib/infra_common.sh"

target="" pr="" plan_dir=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --pr) pr="${2:?--pr needs a value}"; shift 2 ;;
    --plan-dir) plan_dir="${2:?--plan-dir needs a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
[ -z "${pr}" ] || [[ "${pr}" =~ ^[1-9][0-9]*$ ]] || die "--pr must be a positive integer"
need terraform
[ -z "${pr}" ] || need gh
load_target "${target}"
check_aws_account
init_terraform_root
heading="Terraform plan — \`iac/${TF_ROOT}\` (${TARGET_ENVIRONMENT})"

if [ -z "${pr}" ]; then
  plan_dir="${plan_dir:-${TF_DATA_DIR}}"
  terraform plan -input=false -lock-timeout=120s ${TF_ENV_ARGS[@]+"${TF_ENV_ARGS[@]}"} -out="${plan_dir}/tfplan"
  terraform show -no-color "${plan_dir}/tfplan" > "${plan_dir}/plan.txt"
  "${DEPLOYCTL}/bash/infra/summarize_terraform_plan.sh" "${heading}" \
    "${plan_dir}/tfplan" "${plan_dir}/plan.txt" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
  exit 0
fi

: "${GITHUB_STEP_SUMMARY:?GITHUB_STEP_SUMMARY not set — run inside GitHub Actions}"
terraform validate
rm -f "${TF_DATA_DIR}/tfplan"
# A preview never takes the remote lock: superseded CI runs are cancellable and can strand it. The
# comment is posted even when the plan errors.
status=0
terraform plan -input=false -lock=false -no-color ${TF_ENV_ARGS[@]+"${TF_ENV_ARGS[@]}"} -out="${TF_DATA_DIR}/tfplan" 2>&1 |
  tee "${TF_DATA_DIR}/plan_output.txt" || status=$?
outcome=success
[ "${status}" -eq 0 ] || outcome=failure
"${DEPLOYCTL}/bash/infra/summarize_terraform_plan.sh" "${heading} — ${outcome}" \
  "${TF_DATA_DIR}/tfplan" "${TF_DATA_DIR}/plan_output.txt" > "${TF_DATA_DIR}/plan-comment.md"
cat "${TF_DATA_DIR}/plan-comment.md" >> "${GITHUB_STEP_SUMMARY}"
"${DEPLOYCTL}/bash/infra/post_plan_comment.sh" "${pr}" \
  "<!-- iac-plan:iac/${TF_ROOT}:${TARGET_PROFILE_PREFIX} -->" "${TF_DATA_DIR}/plan-comment.md"
exit "${status}"
