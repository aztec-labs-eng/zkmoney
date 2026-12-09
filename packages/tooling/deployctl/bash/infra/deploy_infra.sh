#!/usr/bin/env bash
# Applies the target's terraform root from a fresh prepare_infra.sh plan. A playground deployment
# seeds its secrets before the plan and bootstraps its database after the apply. --dry-run plans
# only.
#
# Usage: deployctl infra deploy --target <target> [--dry-run]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"
source "${DEPLOYCTL}/bash/lib/infra_common.sh"

target="" dry_run=false
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
[ "${dry_run}" = false ] || exec "${DEPLOYCTL}/bash/infra/prepare_infra.sh" --target "${target}"
need terraform
load_target "${target}"
check_aws_account

plan_dir=""
plan_args=()
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  iac/scripts/seed-secrets.sh "${TARGET}"
  plan_dir="$(mktemp -d)"
  trap 'rm -rf "${plan_dir}"' EXIT
  plan_args=(--plan-dir "${plan_dir}")
fi
"${DEPLOYCTL}/bash/infra/prepare_infra.sh" --target "${TARGET}" ${plan_args[@]+"${plan_args[@]}"}
init_terraform_root
plan="${plan_dir:-${TF_DATA_DIR}}/tfplan"
[ -z "${plan_dir}" ] || save_playground_resolver_input "${plan}"
terraform apply -input=false -lock-timeout=120s "${plan}"
echo "### ✅ \`iac/${TF_ROOT}\` (${TARGET_ENVIRONMENT}) applied" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
cd "${REPO_ROOT}"
[ -z "${TARGET_DEPLOYMENT}" ] || node "${DEPLOYCTL}/src/playground/bootstrap_database.ts" "${TARGET}"
