#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ACTION="${1:?check, pending, or settled required}"
source "${HERE}/target-env.sh" "${2:?target required}"
[ -n "${TARGET_INSTALLATION}" ] || exit 0
BUCKET="$("${HERE}/read-ssm-facts.sh" -o "${TARGET}" deploy/state-bucket)"
[ "${BUCKET}" != NONE ] || exit 0
KEY=contracts-binding.json
DOCUMENT="$(mktemp)"
ERR="$(mktemp)"
trap 'rm -f "${DOCUMENT}" "${ERR}"' EXIT
binding="$(jq -c '{generation, rollupVersion: .shared.rollupVersion, oxide}' "${TARGET_FILE}")"
if [ "${ACTION}" = check ]; then
  if aws s3api get-object --bucket "${BUCKET}" --key "${KEY}" "${DOCUMENT}" >/dev/null 2>"${ERR}"; then
    jq -e --argjson binding "${binding}" \
      '.status == "settled" or (.status == "pending" and .binding == $binding)' "${DOCUMENT}" >/dev/null || {
        echo "Installation has an unfinished contract deployment on another binding. Resume it before changing generations or rollups." >&2
        exit 1
      }
  else
    grep -qE 'NoSuchKey|Not Found|404' "${ERR}" || { cat "${ERR}" >&2; exit 1; }
  fi
elif [[ "${ACTION}" = pending || "${ACTION}" = settled ]]; then
  jq -n --arg status "${ACTION}" --argjson binding "${binding}" '{status: $status, binding: $binding}' > "${DOCUMENT}"
  aws s3api put-object --bucket "${BUCKET}" --key "${KEY}" --body "${DOCUMENT}" \
    --content-type application/json >/dev/null
else
  echo "Unknown contracts binding action" >&2; exit 1
fi
