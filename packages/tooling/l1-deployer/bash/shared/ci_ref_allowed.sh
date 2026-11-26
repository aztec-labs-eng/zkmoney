#!/usr/bin/env bash
# ci_ref_allowed.sh REF: succeeds when the ciAllowedRefs of the target that deploys TARGET_ENVIRONMENT list REF, the
# same refs its CI role trusts.
set -euo pipefail

[[ $# -eq 1 ]] || { echo 'usage: ci_ref_allowed.sh REF' >&2; exit 2; }
environment=${TARGET_ENVIRONMENT:?TARGET_ENVIRONMENT is required}
[[ $environment =~ ^[a-z][a-z0-9-]*$ ]] || { echo "Invalid environment: $environment" >&2; exit 2; }
# shellcheck source=bash/lib/targets.sh
source "$(dirname "$0")/../lib/targets.sh"
periphery_target "$environment" | jq -e --arg ref "$1" '
  .oxidePeriphery.ciAllowedRefs
  | if type == "array" then index($ref) != null else error("the target has no ciAllowedRefs") end' > /dev/null
