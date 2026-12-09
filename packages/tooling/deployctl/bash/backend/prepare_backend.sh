#!/usr/bin/env bash
# Builds and pushes the target's backend service images, tagged <service>-<commit>; an image already
# pushed is reused. A playground deployment must have its database. $IMAGE_CONTEXT, when set, is the
# frozen source to build from; otherwise the checkout's tracked files are frozen here.
#
# Usage: deployctl backend prepare --target <target> [--services <csv>]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/deploy_common.sh"

target="" services=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --services) services="${2:?--services needs a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
need docker
load_target "${target}"
check_aws_account
require_clean_worktree

[ -z "${TARGET_DEPLOYMENT}" ] || node "${DEPLOYCTL}/src/playground/check_database.ts" "${TARGET}"
if [ -z "${IMAGE_CONTEXT:-}" ] && { [ -z "${TARGET_DEPLOYMENT}" ] || [ "${services}" != resolver-service ]; }; then
  IMAGE_CONTEXT="$("${DEPLOYCTL}/bash/backend/freeze_image_context.sh")"
  trap 'rm -rf "${IMAGE_CONTEXT}"' EXIT
fi
"${DEPLOYCTL}/bash/backend/build_service_images.sh" "${TARGET}" "$(git rev-parse HEAD)" "${IMAGE_CONTEXT:-}" "${services}"
