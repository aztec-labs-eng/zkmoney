#!/usr/bin/env bash
# Composes the contracts slice into the local profile version for <full-sha>: the contracts from
# the envelope the deploy wrote at $MANIFEST_SLICE_PATH, and the oxide block from
# $OXIDE_MANIFEST_URL plus $OXIDE_PORTAL, asserted against the envelope's own provenance so the
# recorded portal can only come from the read the deploy bound itself to. Assets: DAI at that
# deployment, then targets/<tier>.json's other assets, each pinned to its manifest entry's cut.
# The target's `portals`, `holdings` and `holdingCopy` go in as written, once the same read shows
# the pinned deployment carries them and every holding the wallet lists has words.
#
# Usage: compose_contracts_slice.sh <target> <full-sha> [slot]

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
SHA="${2:?full commit sha required}"
read_store_facts
open_config_profile_version

SLOT="$("${DEPLOYCTL}/bash/shared/resolve_contract_slot.sh" "${3:-}")"
OXIDE_MANIFEST="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset — cannot publish}"
OXIDE_PORTAL_VAL="${OXIDE_PORTAL:?OXIDE_PORTAL unset — cannot publish}"
SLICE_FILE="${MANIFEST_SLICE_PATH:?MANIFEST_SLICE_PATH unset — the deploy writes the envelope this composes}"
[ -f "${SLICE_FILE}" ] ||
  { echo "no contracts envelope at ${SLICE_FILE} — did the contract deploy run?" >&2; exit 1; }

# Shape before identity: an envelope with a null or empty contracts map matches every
# provenance field and still composes a version the profile schema rejects. Slurped, because
# a concatenated file's later document would otherwise decide the exit status while the
# merge below reads the first one.
jq -se '
  length == 1
  and (.[0] |
    (.network | type == "string" and length > 0)
    and (.slot | type == "string" and length > 0)
    and (.gitSha | type == "string" and length > 0)
    and (.oxide.manifestUrl | type == "string" and length > 0)
    and (.oxide.portal | type == "string" and test("^0x[0-9a-fA-F]{40}\\z"))
    and (.oxide.timestamp | type == "string" and length > 0)
    and ((.oxide.manifestSha256 // null) == null
         or (.oxide.manifestSha256 | type == "string" and test("^[0-9a-f]{64}\\z")))
    and ((.oxide.gitSha // null) == null
         or (.oxide.gitSha | type == "string" and test("^[0-9a-f]{40}\\z")))
    and (.contracts | type == "object" and length > 0)
    and (.contracts.claimFpc.address | type == "string" and test("^0x[0-9a-fA-F]{64}\\z"))
    and (.contracts.claimFpc.classId | type == "string" and test("^0x[0-9a-fA-F]{64}\\z"))
    and (.contracts.claimFpc.meta.configHash | type == "string" and length > 0)
    and (.contracts.claimFpc.meta | has("policyManifest")))
' "${SLICE_FILE}" >/dev/null 2>&1 ||
  { echo "malformed contracts envelope at ${SLICE_FILE}" >&2; exit 1; }

# The envelope must describe THIS deployment, and the oxide entry it pins is the one the
# deploy actually read — not a separately configured expectation nobody compared to anything.
drift="$(jq -rs --arg n "${NETWORK}" --arg s "${SLOT}" --arg sha "${SHA}" \
  --arg url "${OXIDE_MANIFEST}" --arg portal "${OXIDE_PORTAL_VAL}" \
  --arg digest "${PLAYGROUND_APP_MANIFEST_SHA256:-}" '.[0] |
  [ if .network != $n then "network \(.network) != \($n)" else empty end,
    if .slot != $s then "slot \(.slot) != \($s)" else empty end,
    if .gitSha != $sha then "gitSha \(.gitSha) != \($sha)" else empty end,
    if .oxide.manifestUrl != $url then "oxide.manifestUrl \(.oxide.manifestUrl) != \($url)" else empty end,
    if (.oxide.manifestSha256 // "") != $digest then "oxide manifest SHA-256 differs from the publication pin" else empty end,
    if (.oxide.portal | ascii_downcase) != ($portal | ascii_downcase) then "oxide.portal \(.oxide.portal) != \($portal)" else empty end
  ] | join("; ")' "${SLICE_FILE}")"
[ -z "${drift}" ] ||
  { echo "contracts envelope at ${SLICE_FILE} describes another deployment: ${drift}" >&2; exit 1; }

if [ -n "${TARGET_DEPLOYMENT}" ]; then
  rollup="$(jq -er '.oxide.rollupVersion' "${SLICE_FILE}")"
  doc="$(jq --arg rollup "${rollup}" '.shared.rollupVersion = $rollup' <<< "${doc}")"
fi

# The target's other assets and its holdings sit in the same manifest, checked against one read.
extra_assets="$(jq -c '.assets // []' "${TARGET_FILE}")"
holding_keys="$(jq -c '{portals, holdings, holdingCopy} | with_entries(select(.value != null))' \
  "${TARGET_FILE}")"
if [ "${extra_assets}" != "[]" ] || [ "${holding_keys}" != "{}" ]; then
  if [ -n "${PLAYGROUND_APP_MANIFEST_SHA256:-}" ]; then
    oxide_doc="$(read_pinned_app_manifest "${OXIDE_MANIFEST}")"
  else
    oxide_doc="$(curl -fsS --max-time 30 "${OXIDE_MANIFEST}")" ||
      { echo "cannot read ${OXIDE_MANIFEST} to pin ${TARGET}'s assets and holdings" >&2; exit 1; }
  fi
  oxide_entries="$(printf '%s' "${oxide_doc}" | oxide_manifest_entries)" ||
    { echo "${OXIDE_MANIFEST} is not a valid oxide manifest" >&2; exit 1; }
  # This read must still hold the DAI entry the contracts deploy read: a republish since then
  # would put two manifests' cuts in one profile.
  jq -e --slurpfile envelope "${SLICE_FILE}" '
    $envelope[0].oxide as $read
    | first(.[] | select((.portal // "" | ascii_downcase) == ($read.portal | ascii_downcase)))
    | . != null and .updatedAt == $read.timestamp' <<< "${oxide_entries}" >/dev/null ||
    { echo "${OXIDE_MANIFEST} republished ${OXIDE_PORTAL_VAL} since the contracts deploy read it — rerun the contracts layer" >&2; exit 1; }
fi

if [ "${holding_keys}" != "{}" ]; then
  problems="$(printf '%s' "${oxide_doc}" |
    jq -c --slurpfile envelope "${SLICE_FILE}" --argjson keys "${holding_keys}" \
      '{manifest: ., portal: $envelope[0].oxide.portal} + $keys' |
    profile_holdings_problems 2>&1)" ||
    { echo "${TARGET_FILE}'s holdings do not fit the deployment ${OXIDE_MANIFEST} pins:" >&2
      echo "${problems}" >&2; exit 1; }
fi

if [ "${extra_assets}" != "[]" ]; then
  extra_assets="$(jq -c --argjson entries "${oxide_entries}" '
    map(. as $asset
      | (first($entries[] | select((.portal // "" | ascii_downcase)
          == ($asset.portal | ascii_downcase))) // null) as $entry
      | if $entry == null then error("no manifest entry for \($asset.symbol) at \($asset.portal)")
        elif ($entry.gitSha // "" | test("^[0-9a-f]{40}$") and (test("^0+$") | not)) | not
        then error("the manifest entry for \($asset.symbol) names no commit to pin")
        else {symbol: $asset.symbol, portal: $entry.portal, expectedGitSha: $entry.gitSha}
        end)' <<< "${extra_assets}")" ||
    { echo "${TARGET_FILE} lists an asset ${OXIDE_MANIFEST} cannot pin" >&2; exit 1; }
fi

doc="$(echo "${doc}" | jq --arg ver "${ver}" --slurpfile envelope "${SLICE_FILE}" \
  --arg omanifest "${OXIDE_MANIFEST}" --argjson extra "${extra_assets}" \
  --argjson holdingKeys "${holding_keys}" '
  ($envelope[0].oxide | if .gitSha then {expectedGitSha: .gitSha} else {} end) as $pin
  | .versions[$ver] += ({
    oxide: ({manifestUrl: $omanifest, portal: $envelope[0].oxide.portal} + $pin),
    assets: ([{symbol: "DAI", portal: $envelope[0].oxide.portal} + $pin] + $extra)}
    + {contracts: $envelope[0].contracts} + $holdingKeys)')"
save_config_profile_version
