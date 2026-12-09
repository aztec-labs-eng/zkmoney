#!/usr/bin/env bash
# Publishes packages/web-wallet/dist to the target's CDN and rolls the /svc proxy code. It ships the
# bundle prepare_web.sh built; it never builds one.
#
# Usage: deployctl web deploy --target <target> [--assets-only]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"

target="" assets_only=()
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --assets-only) assets_only=(--assets-only); shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
load_target "${target}"
check_aws_account
require_clean_worktree
exec "${DEPLOYCTL}/bash/web/publish_wallet_bundle.sh" "${TARGET}" "${assets_only[@]}"
