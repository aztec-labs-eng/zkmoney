#!/usr/bin/env bash
# Plans the full contract graph: checks the deploy can start, resolves every address and reports
# what a deploy would send, sending nothing.
#
# Usage: deployctl contracts prepare --target <target> [--slot <version>]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"

target="" slot=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
need pnpm
load_target "${target}"
check_aws_account
exec "${DEPLOYCTL}/bash/contracts/run_contract_deployer.sh" "${TARGET}" --plan ${slot:+--slot "${slot}"}
