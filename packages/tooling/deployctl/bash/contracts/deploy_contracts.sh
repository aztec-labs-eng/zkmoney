#!/usr/bin/env bash
# Deploys the full contract graph; the on-chain inventory decides what is sent. --dry-run sends
# nothing.
#
# Usage: deployctl contracts deploy --target <target> [--slot <version>] [--dry-run]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"

target="" slot="" dry_run=false
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
need pnpm
load_target "${target}"
check_aws_account
[ "${dry_run}" = true ] || require_clean_worktree
if [ -n "${TARGET_DEPLOYMENT}" ] && [ "${dry_run}" = false ]; then
  source "${DEPLOYCTL}/bash/lib/playground_release.sh"
  require_legacy_go_live "${TARGET}"
  require_new_legacy_contracts
fi
args=("${TARGET}")
[ -z "${slot}" ] || args+=(--slot "${slot}")
[ "${dry_run}" = false ] || args+=(--dry-run)
exec "${DEPLOYCTL}/bash/contracts/run_contract_deployer.sh" "${args[@]}"
