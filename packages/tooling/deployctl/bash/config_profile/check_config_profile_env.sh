#!/usr/bin/env bash
# Fails before anything mutates when the environment lacks what a layer's profile slice needs.
# Reads only the environment and the resolved target.
#
# Usage: check_config_profile_env.sh <target> infra|contracts...

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
shift
[ $# -gt 0 ] || { echo "name at least one layer" >&2; exit 1; }
for layer in "$@"; do
  case "${layer}" in
    infra) ;;
    contracts)
      : "${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset — the contracts publish will fail}"
      : "${OXIDE_PORTAL:?OXIDE_PORTAL unset — the contracts publish will fail}"
      ;;
    *) echo "unknown layer '${layer}' (infra|contracts)" >&2; exit 1 ;;
  esac
done
echo "publish env ok (${PROFILE_ID}: $*)"
