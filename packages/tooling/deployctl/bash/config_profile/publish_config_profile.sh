#!/usr/bin/env bash
# Publishes the composed profile version for <full-sha> to the store, leaving current.json alone, so
# it is safe to run before the roll: the roll pins this version while current.json keeps serving the
# tasks already up. The version id goes to stdout and to $GITHUB_OUTPUT when set.
#
# A key another publish allocated is never overwritten. A re-run of this same commit may correct its
# own version in place, compare-and-swapped on the ETag it read; that exceptional mutable path waits
# for its invalidation before the version is handed to the roll.
#
# Usage: publish_config_profile.sh <target> <full-sha>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
SHA="${2:?full commit sha required}"
read_store_facts

[ -f "${OUT_FILE}" ] || { echo "nothing composed — no ${OUT_FILE}" >&2; exit 1; }
doc="$(cat "${OUT_FILE}")"
ver="$(echo "${doc}" | sha_ver)"
[ -n "${ver}" ] || { echo "no entry for ${SHA:0:8} in ${OUT_FILE} — nothing to publish" >&2; exit 1; }
# The document IS the version: one entry, naming itself.
[ "$(echo "${doc}" | jq -r '.versions | length')" = 1 ] && [ "$(echo "${doc}" | jq -r .current)" = "${ver}" ] ||
  { echo "publish: ${OUT_FILE} must carry ${ver} as its only entry and its current — recompose from a clean scratch dir" >&2; exit 1; }

# Compose stamped publishedAt. Do not stamp it again here: the version publish and the promote
# must agree on the exact bytes the new tasks rolled on.
echo "${doc}" | jq . > "${OUT_FILE}"

# The store accepts only what the profile validator accepts — the same rulebook CI runs over
# committed profiles (schema plus current-resolution), so this can never publish a document no
# client could load.
abs_out="$(cd "$(dirname "${OUT_FILE}")" && pwd)/$(basename "${OUT_FILE}")"
pnpm --dir packages/backend/config-service --silent validate "${abs_out}" ||
  { echo "publish: composed profile fails validation — refusing to publish" >&2; exit 1; }
# Live, so not part of validate: a wallet without a baked L1 RPC dials this one.
pnpm --dir packages/backend/config-service --silent check:l1-rpc "${abs_out}" ||
  { echo "publish: the profile's L1 RPC cannot price swaps — refusing to publish" >&2; exit 1; }

if [ "${CS_BUCKET}" = NONE ]; then
  echo "::warning::config-service infra disabled for ${TARGET} — profile composed at ${OUT_FILE} but NOT persisted"
  exit 0
fi

vkey="$(version_key "${ver}")"
put_args=(--bucket "${CS_BUCKET}" --key "${vkey}" --body "${OUT_FILE}"
  --content-type application/json --cache-control "public, max-age=60, must-revalidate"
  --metadata "gitsha=${SHA}")
write_version=false
corrected_version=false
rc=0; meta="$(head_key "${vkey}")" || rc=$?
case "${rc}" in
  0)
    owner="$(jq -r '.Metadata.gitsha // empty' <<< "${meta}")"
    [ "${owner}" = "${SHA}" ] ||
      { echo "publish: ${vkey} already belongs to gitSha ${owner:0:8}, not ${SHA:0:8} — another publish took the key; delete ${OUT_FILE} and recompose" >&2; exit 1; }
    stored_tmp="$(mktemp)"
    fetch_key "${vkey}" "${stored_tmp}" ||
      { rm -f "${stored_tmp}"; echo "publish: ${vkey} vanished after it was read; re-run" >&2; exit 1; }
    if ! cmp -s "${stored_tmp}" "${OUT_FILE}"; then
      put_args+=(--if-match "$(jq -r .ETag <<< "${meta}")")
      write_version=true
      corrected_version=true
    fi
    rm -f "${stored_tmp}"
    ;;
  1)
    put_args+=(--if-none-match '*')
    write_version=true
    ;;
  *) exit 1 ;;
esac
if [ "${write_version}" = true ]; then
  put_err="$(mktemp)"
  if ! aws s3api put-object "${put_args[@]}" >/dev/null 2>"${put_err}"; then
    if grep -q 'PreconditionFailed\|412' "${put_err}"; then
      echo "s3://${CS_BUCKET}/${vkey} changed since it was read (another publish?); re-run" >&2
    else
      cat "${put_err}" >&2
    fi
    rm -f "${put_err}"; exit 1
  fi
  rm -f "${put_err}"
  echo "published s3://${CS_BUCKET}/${vkey}"
else
  echo "unchanged s3://${CS_BUCKET}/${vkey}"
fi

if [ "${corrected_version}" = true ]; then
  invalidation_id="$(aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
    --paths "/${vkey}" --query 'Invalidation.Id' --output text)"
  [ -n "${invalidation_id}" ] && [ "${invalidation_id}" != None ] ||
    { echo "publish: CloudFront returned no invalidation id for /${vkey}" >&2; exit 1; }
  aws cloudfront wait invalidation-completed --distribution-id "${CS_DISTRIBUTION}" \
    --id "${invalidation_id}"
  echo "corrected /${vkey}; invalidation ${invalidation_id} completed"
fi
[ -z "${GITHUB_OUTPUT:-}" ] || echo "version=${ver}" >> "${GITHUB_OUTPUT}"
