#!/usr/bin/env bash
# Builds packages/web-wallet/dist for the target. $BAKE_PROFILE_DIR, set by a deploy that composed
# this release's profile, bakes those bytes. In CI it also checks that the environment's endpoints
# reached the bundle.
#
# Usage: deployctl web prepare --target <target>

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"

target=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
need pnpm
REQUIRE_SOURCE_GENERATIONS=true "${DEPLOYCTL}/bash/web/build_wallet_bundle.sh" "${target}"
[ "${GITHUB_ACTIONS:-}" != true ] || "${DEPLOYCTL}/bash/web/assert_bundle_baked.sh" packages/web-wallet/dist
