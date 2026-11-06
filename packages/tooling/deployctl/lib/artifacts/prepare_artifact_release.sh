#!/usr/bin/env bash
# Carries artifact history forward, adds this checkout's compiled classes, and pins the generated
# manifest into the composed local profile version for <full-sha>.
#
# Usage: prepare_artifact_release.sh <target> <full-sha>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/artifact_store.sh" "${1:?target required}"
SHA="${2:?full commit sha required}"
composed_version >/dev/null

previous_profile="$(mktemp)"
previous_manifest="$(mktemp)"
trap 'rm -f "${previous_profile}" "${previous_manifest}"' EXIT
fetch_base "${previous_profile}" "${previous_manifest}"
prepare_args=(--profile "$(abspath "${OUT_FILE}")"
  --artifact-root "$(abspath packages/contracts/src/artifacts/target)")
[ "${HAS_BASE}" != true ] ||
  prepare_args+=(--previous-profile "${previous_profile}" --previous-manifest "${previous_manifest}")
pnpm --dir packages/backend/config-service --silent prepare:artifact-release -- "${prepare_args[@]}"
