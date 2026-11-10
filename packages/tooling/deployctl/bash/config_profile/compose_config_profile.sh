#!/usr/bin/env bash
# Composes both slices of the local profile version for <full-sha>, the contracts slice on top of
# the infra slice, pins its class release into it, and embeds the committed OHTTP pin and pick.
#
# Usage: compose_config_profile.sh <target> <full-sha> [slot]

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"${here}/compose_infra_slice.sh" "${1:?target required}" "${2:?full commit sha required}"
"${here}/compose_contracts_slice.sh" "$1" "$2" "${3:-}"
"${here}/prepare_class_release.sh" "$1" "$2"

source "${here}/../lib/config_profile_common.sh"
load_config_profile "$1"
pnpm --dir packages/backend/config-service --silent embed:ohttp \
  "$(cd "$(dirname "${OUT_FILE}")" && pwd)/$(basename "${OUT_FILE}")"
