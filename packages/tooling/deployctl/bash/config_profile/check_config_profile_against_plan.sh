#!/usr/bin/env bash
# Stops a deploy whose composed profile differs from the one planned before it sent anything. Each
# compose stamps its own `publishedAt` and `deployedAt`; every other byte must agree.
#
# Usage: check_config_profile_against_plan.sh <target> <planned-profiles-dir> <deployed-profiles-dir>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/target_common.sh"
load_target_env "${1:?target required}"
profile="${TARGET_PROFILE_PREFIX}-${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset}.json"
planned="${2:?planned profiles dir required}/${profile}"
deployed="${3:?deployed profiles dir required}/${profile}"

# -e fails an empty file, which jq otherwise reads as no documents.
without_compose_stamps() { jq -eS 'del(.publishedAt) | .versions[] |= del(.deployedAt)' "$1"; }

# Read before comparing: a failure inside diff's process substitution would not stop the script.
planned_doc="$(without_compose_stamps "${planned}")"
deployed_doc="$(without_compose_stamps "${deployed}")"
if ! diff -u --label planned --label deployed <(echo "${planned_doc}") <(echo "${deployed_doc}"); then
  echo "::error::the deployed profile differs from the plan; refusing to publish it"
  exit 1
fi
echo "deployed profile matches the plan (${profile})"
