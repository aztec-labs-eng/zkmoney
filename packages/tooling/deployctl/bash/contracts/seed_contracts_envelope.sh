#!/usr/bin/env bash
# Seeds $MANIFEST_SLICE_PATH with current.json's live contracts, so the deploy's ClaimFPC carry sees
# the previous generation. A live portal missing from the manifest starts with empty retired ClaimFPC
# history. The pinned portal must still match the profile's rollup.
#
# Usage: seed_contracts_envelope.sh <target>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
read_store_facts

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
SLICE_FILE="${MANIFEST_SLICE_PATH:?MANIFEST_SLICE_PATH unset — nothing to seed}"
if [ "${CS_BUCKET}" = NONE ]; then
  echo "seed-envelope: config-service infra disabled for ${TARGET} — no previous generation to carry"
  exit 0
fi
prev="$(mktemp)"
trap 'rm -f "${prev}"' EXIT
if ! fetch_key "${CURRENT_KEY}" "${prev}"; then
  versions="$(list_versions)"
  [ -n "${versions}" ] || assert_migrated
  echo "seed-envelope: no promoted profile at ${CURRENT_KEY} — nothing to carry"
  exit 0
fi
entry="$(jq -c '.versions[.current] // empty' "${prev}")"
[ -n "${entry}" ] || { echo "seed-envelope: ${CURRENT_KEY} promotes nothing yet — nothing to carry"; exit 0; }

prior_portal="$(jq -r '.oxide.portal // empty' <<< "${entry}")"
[ -n "${prior_portal}" ] ||
  { echo "seed-envelope: ${PROFILE_ID}'s live entry pins no portal — republish it with oxide.portal before carrying it forward" >&2; exit 1; }
claim_fpc="$(jq -r '.contracts.claimFpc | select(.meta.policyManifest != null) | .address // empty' <<< "${entry}")"
MANIFEST_URL="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"
PORTAL_PIN="${OXIDE_PORTAL:?seed-envelope: OXIDE_PORTAL unset}"
if [ -n "${PLAYGROUND_APP_MANIFEST_SHA256:-}" ]; then
  manifest="$(read_pinned_app_manifest "${MANIFEST_URL}")"
else
  manifest="$(curl -fsSL "${MANIFEST_URL}")" ||
    { echo "seed-envelope: cannot read ${MANIFEST_URL}" >&2; exit 1; }
fi
manifest_entries="$(printf '%s' "${manifest}" | oxide_manifest_entries)" ||
  { echo "seed-envelope: ${MANIFEST_URL} is not a valid oxide manifest" >&2; exit 1; }

profile_rollup="$(jq -r '.shared.rollupVersion // empty' "${prev}")"
pinned_rollup="$(jq -r --arg p "${PORTAL_PIN}" '
  first(.[] | select((.portal // "" | ascii_downcase) == ($p | ascii_downcase))) | .rollupVersion // empty
' <<< "${manifest_entries}")"
[ -n "${pinned_rollup}" ] ||
  { echo "seed-envelope: ${MANIFEST_URL} has no entry for the pinned portal ${PORTAL_PIN} (live entry pins ${prior_portal})" >&2; exit 1; }
[ "${profile_rollup}" = "${pinned_rollup}" ] ||
  { echo "seed-envelope: ${PROFILE_ID} (live portal ${prior_portal}) is on rollup ${profile_rollup:-<unset>} but the pinned deployment ${PORTAL_PIN} is on rollup ${pinned_rollup} — a seed across rollups is refused" >&2; exit 1; }

if [ "$(lower "${prior_portal}")" != "$(lower "${PORTAL_PIN}")" ]; then
  verdict="$(jq -r --arg a "${prior_portal}" --arg b "${PORTAL_PIN}" '
    def find($p): first(.[] | select((.portal // "" | ascii_downcase) == ($p | ascii_downcase))) // null;
    find($a) as $x | find($b) as $y
    | if $x == null then "no entry for the live portal \($a)"
      elif $y == null then "no entry for the pinned portal \($b)"
      elif $x.rollupVersion != $y.rollupVersion then "rollup \($x.rollupVersion) (\($a)) != \($y.rollupVersion) (\($b))"
      else "ok \($y.rollupVersion)" end' <<< "${manifest_entries}")"
  case "${verdict}" in
    "no entry for the live portal "*)
      jq -n '{contracts: {}}' > "${SLICE_FILE}"
      echo "::warning::seed-envelope: ${verdict} in ${MANIFEST_URL}; ${PROFILE_ID} will publish without previous ClaimFPC history" >&2
      exit 0 ;;
    "ok "*)
      [ -n "${claim_fpc}" ] ||
        { echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN}, but ${PROFILE_ID}'s live entry carries no ClaimFPC policy to retire" >&2; exit 1; }
      echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN} on rollup ${verdict#ok }" ;;
    *) echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN} refused: ${verdict} in ${MANIFEST_URL}" >&2; exit 1 ;;
  esac
fi

jq -n --argjson entry "${entry}" '{contracts: $entry.contracts}' > "${SLICE_FILE}"
echo "seed-envelope: ${SLICE_FILE} carries ${PROFILE_ID}'s live contracts (ClaimFPC ${claim_fpc:-absent})"
