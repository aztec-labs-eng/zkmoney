#!/usr/bin/env bash
# Runs prepare_backend.sh, then rolls the target's backend services onto this commit's images.
# $CONFIG_VERSION, when set, pins the config-profile version the new tasks resolve.
#
# Usage: deployctl backend deploy --target <target> [--services <csv>]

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
"${DEPLOYCTL}/bash/backend/prepare_backend.sh" --target "${target}" ${services:+--services "${services}"}
load_target "${target}"
"${DEPLOYCTL}/bash/backend/roll_services.sh" "${TARGET}" "$(git rev-parse HEAD)" "${services}"
