#!/usr/bin/env bash
# Composes both slices of the local profile version for <full-sha>, the contracts slice on top of
# the infra slice, and pins its artifact release into it.
#
# Usage: compose_profile.sh <target> <full-sha> [slot]

set -euo pipefail

here="$(dirname "${BASH_SOURCE[0]}")"
"${here}/compose_infra_slice.sh" "${1:?target required}" "${2:?full commit sha required}"
"${here}/compose_contracts_slice.sh" "$1" "$2" "${3:-}"
"${here}/../artifacts/prepare_artifact_release.sh" "$1" "$2"
