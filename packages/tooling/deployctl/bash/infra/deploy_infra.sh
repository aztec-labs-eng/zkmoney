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

[ -z "${TARGET_DEPLOYMENT}" ] || iac/scripts/seed-secrets.sh "${TARGET}"
"${DEPLOYCTL}/bash/infra/prepare_infra.sh" --target "${TARGET}"
init_terraform_root
terraform apply -input=false -lock-timeout=120s "${TF_DATA_DIR}/tfplan"
echo "### ✅ \`iac/${TF_ROOT}\` (${TARGET_ENVIRONMENT}) applied" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
cd "${REPO_ROOT}"
[ -z "${TARGET_DEPLOYMENT}" ] || node "${DEPLOYCTL}/src/playground/bootstrap_database.ts" "${TARGET}"
