#!/usr/bin/env bash
# Records current.json's ETag and the previous generation's profile before a deploy mutates
# anything; a later promotion must present the same ETag. Prints
# {currentEtag, previousGenerationProfile}, and writes both to $GITHUB_OUTPUT when set.
#
# Usage: [BOOTSTRAP_GENERATION=true [NO_PREVIOUS_GENERATION=true]] snapshot_config_profile.sh <target>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
read_store_facts

bootstrap="${BOOTSTRAP_GENERATION:-false}"
[ "${bootstrap}" = true ] || [ "${bootstrap}" = false ] || {
  echo "BOOTSTRAP_GENERATION must be true or false" >&2
  exit 1
}
no_previous="${NO_PREVIOUS_GENERATION:-false}"
[ "${no_previous}" = true ] || [ "${no_previous}" = false ] || {
  echo "NO_PREVIOUS_GENERATION must be true or false" >&2
  exit 1
}
[ "${bootstrap}" = true ] || [ "${no_previous}" = false ] || {
  echo "NO_PREVIOUS_GENERATION requires BOOTSTRAP_GENERATION=true" >&2
  exit 1
}
[[ "${GENERATION}" =~ ^v(0|[1-9][0-9]*)$ ]] || {
  echo "MANIFEST_AZTEC_VERSION must be vN, got '${GENERATION}'" >&2
  exit 1
}
generation_number="${BASH_REMATCH[1]}"
previous_generation_profile=""
if [ "${CS_BUCKET}" = NONE ]; then
  current_etag=ABSENT
else
  rc=0; meta="$(head_key "${CURRENT_KEY}")" || rc=$?
  case "${rc}" in
    0) current_etag="$(jq -er .ETag <<< "${meta}")" ;;
    1) current_etag=ABSENT ;;
    *) exit 1 ;;
  esac
fi

current_tmp="$(mktemp)"
trap 'rm -f "${current_tmp}"' EXIT
if [ -n "${TARGET_DEPLOYMENT}" ] && [ "${current_etag}" = ABSENT ]; then
  bootstrap=true
  if [ "${generation_number}" -le "${ORIGIN_GENERATION}" ] || [ "${CS_BUCKET}" = NONE ] || \
    ! fetch_key "profiles/v$((generation_number - 1))/current.json" "${current_tmp}"; then
    no_previous=true
  fi
fi
if [ "${bootstrap}" = true ]; then
  [ "${current_etag}" = ABSENT ] || {
    echo "snapshot: --bootstrap-generation requires ${CURRENT_KEY} to be absent" >&2
    exit 1
  }
  if [ "${generation_number}" -gt "${ORIGIN_GENERATION}" ] && [ "${no_previous}" = false ]; then
    previous_generation="v$((generation_number - 1))"
    previous_key="profiles/${previous_generation}/current.json"
    [ "${CS_BUCKET}" != NONE ] && fetch_key "${previous_key}" "${current_tmp}" || {
      echo "snapshot: no promoted profile at ${previous_key}; use --no-previous-generation for a fresh tier" >&2
      exit 1
    }
    ver="$(jq -er '.current as $v | select(.versions[$v] != null) | $v' "${current_tmp}")"
    domain="$(aws cloudfront get-distribution --id "${CS_DISTRIBUTION}" \
      --query 'Distribution.DomainName' --output text)"
    [ -n "${domain}" ] && [ "${domain}" != None ] || {
      echo "cannot resolve config-service CloudFront domain for ${CS_DISTRIBUTION}" >&2
      exit 1
    }
    previous_generation_profile="https://${domain}/profiles/${previous_generation}/${ver}.json"
  fi
else
  [ "${current_etag}" != ABSENT ] || {
    echo "snapshot: ${CURRENT_KEY} is absent; use --bootstrap-generation" >&2
    exit 1
  }
  fetch_key "${CURRENT_KEY}" "${current_tmp}" || {
    echo "snapshot: ${CURRENT_KEY} vanished after it was read" >&2
    exit 1
  }
  previous_generation_profile="$(jq -r '.shared.previousGenerationProfile // empty' "${current_tmp}")"
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "current_etag=${current_etag}" >> "${GITHUB_OUTPUT}"
  echo "previous_generation_profile=${previous_generation_profile}" >> "${GITHUB_OUTPUT}"
fi
jq -cn --arg etag "${current_etag}" --arg previous "${previous_generation_profile}" \
  '{currentEtag: $etag, previousGenerationProfile: (if $previous == "" then null else $previous end)}'
