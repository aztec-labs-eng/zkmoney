#!/usr/bin/env bash
# Print the deployment's rollup generation from the target document shared by Terraform and publishers.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:?target required}"
TARGET_FILE="${REPO_ROOT}/targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }

GENERATION="$(jq -er '.profileGeneration | select(type == "string")' "${TARGET_FILE}")" ||
  { echo "${TARGET_FILE}: profileGeneration must be set" >&2; exit 1; }
[[ "${GENERATION}" =~ ^v[1-9][0-9]*$ ]] ||
  { echo "${TARGET_FILE}: profileGeneration must be v<positive integer>, got '${GENERATION}'" >&2; exit 1; }
printf '%s\n' "${GENERATION}"
