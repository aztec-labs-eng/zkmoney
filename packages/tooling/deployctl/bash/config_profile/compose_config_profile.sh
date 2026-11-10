#!/usr/bin/env bash
# Composes both slices of the local profile version for <full-sha>, the contracts slice on top of
# the infra slice, and pins its class release into it.
#
# Usage: compose_config_profile.sh <target> <full-sha> [slot]

set -euo pipefail

here="$(dirname "${BASH_SOURCE[0]}")"
"${here}/compose_infra_slice.sh" "${1:?target required}" "${2:?full commit sha required}"
"${here}/compose_contracts_slice.sh" "$1" "$2" "${3:-}"
"${here}/prepare_class_release.sh" "$1" "$2"
