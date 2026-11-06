#!/usr/bin/env bash
# Promotes the published profile version for <full-sha>: copies its stored bytes to current.json and
# invalidates that path. The version object is never rewritten after the services rolled on it, so
# the stored bytes must equal the composed ones. The destination guard is the ETag this deployment
# snapshotted before it began (ABSENT for none): a changed pointer means another deployment won,
# and retrying with its new ETag would re-authorize the stale promotion.
#
# Usage: EXPECTED_CURRENT_ETAG=<etag|ABSENT> promote_config_profile.sh <target> <full-sha>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
SHA="${2:?full commit sha required}"
read_store_facts

[ -f "${OUT_FILE}" ] || { echo "nothing composed — no ${OUT_FILE}" >&2; exit 1; }
doc="$(cat "${OUT_FILE}")"
ver="$(echo "${doc}" | sha_ver)"
[ -n "${ver}" ] || { echo "no entry for ${SHA:0:8} in ${OUT_FILE} — nothing to promote" >&2; exit 1; }
echo "${doc}" | jq -e --arg ver "${ver}" --arg deployment "${TARGET_DEPLOYMENT}" '.versions[$ver]
  | (.nodeUrl and .l1RpcUrl and .accountServiceUrl and (.zkmoneyApiUrl or $deployment != "") and .paylinkDomain
     and .contracts and .oxide)' >/dev/null ||
  { echo "entry ${ver} is missing a layer's slice — refusing to promote (did a --skip-* omit its publish?)" >&2; exit 1; }
echo "${doc}" | jq . > "${OUT_FILE}"

if [ "${CS_BUCKET}" = NONE ]; then
  echo "::warning::config-service infra disabled for ${TARGET} — nothing to promote"
  exit 0
fi

vkey="$(version_key "${ver}")"
meta="$(head_key "${vkey}")" ||
  { echo "promote: cannot read ${vkey}; publish it first" >&2; exit 1; }
[ "$(jq -r '.Metadata.gitsha // empty' <<< "${meta}")" = "${SHA}" ] ||
  { echo "promote: ${vkey} belongs to another commit" >&2; exit 1; }
stored_tmp="$(mktemp)"
trap 'rm -f "${stored_tmp}"' EXIT
fetch_key "${vkey}" "${stored_tmp}" ||
  { echo "promote: ${vkey} vanished after it was read; re-run" >&2; exit 1; }
cmp -s "${stored_tmp}" "${OUT_FILE}" ||
  { echo "promote: ${vkey} differs from the version the services rolled on — run the full publish and roll again" >&2; exit 1; }

expected_current_etag="${EXPECTED_CURRENT_ETAG:?EXPECTED_CURRENT_ETAG unset — snapshot current before beginning the deploy}"
destination_guard=(--if-match "${expected_current_etag}")
[ "${expected_current_etag}" != ABSENT ] || destination_guard=(--if-none-match '*')
copy_err="$(mktemp)"
if ! aws s3api copy-object --bucket "${CS_BUCKET}" --key "${CURRENT_KEY}" \
  --copy-source "${CS_BUCKET}/${vkey}" --copy-source-if-match "$(jq -r .ETag <<< "${meta}")" \
  "${destination_guard[@]}" --metadata-directive REPLACE --content-type application/json \
  --cache-control "public, max-age=60, must-revalidate" >/dev/null 2>"${copy_err}"; then
  if grep -qE 'PreconditionFailed|ConditionalRequestConflict|412|409' "${copy_err}"; then
    echo "promote: ${CURRENT_KEY} changed since this deploy began — refusing stale promotion; re-run the deploy" >&2
  else
    cat "${copy_err}" >&2
  fi
  rm -f "${copy_err}"
  exit 1
fi
rm -f "${copy_err}"
echo "promoted: current → ${ver} (s3://${CS_BUCKET}/${CURRENT_KEY})"
aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
  --paths "/${CURRENT_KEY}" >/dev/null
