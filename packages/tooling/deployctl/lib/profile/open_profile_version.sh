#!/usr/bin/env bash
# Opens the profile version commit $SHA composes into, as `doc` and `ver`: the local $OUT_FILE when
# it already carries $SHA; else the store's version for $SHA, updated in place; else a fresh
# skeleton under a version one minor past the highest in the store. save_profile_version writes
# `doc` back to $OUT_FILE.
#
# Usage: source open_profile_version.sh (after profile_store.sh, read_store_facts and SHA)

doc=""
ver=""
base_tmp="$(mktemp)"
trap 'rm -f "${base_tmp}"' EXIT
if [ -f "${OUT_FILE}" ]; then ver="$(sha_ver < "${OUT_FILE}")"; fi
if [ -n "${ver}" ]; then
  doc="$(cat "${OUT_FILE}")"
  echo "base: local ${OUT_FILE} (continuing ${SHA:0:8} as ${ver})"
elif [ "${CS_BUCKET}" != NONE ]; then
  # Plain assignments: a listing or stat failure aborts here rather than allocating a second
  # version for a commit that already has one.
  versions="$(list_versions)"
  ver="$(store_version_for_sha <<< "${versions}")"
  if [ -n "${ver}" ]; then
    fetch_key "$(version_key "${ver}")" "${base_tmp}" ||
      { echo "$(version_key "${ver}") vanished between listing and reading it" >&2; exit 1; }
    doc="$(cat "${base_tmp}")"
    echo "base: s3://${CS_BUCKET}/$(version_key "${ver}") — ${ver} already carries ${SHA:0:8}, updating in place"
  else
    [ -n "${versions}" ] || assert_migrated
    ver="$(next_version <<< "${versions}")"
  fi
else
  ver="0.1.0"
fi
if [ -z "${doc}" ]; then
  if [ "${CS_BUCKET}" != NONE ] && [ "${PREVIOUS_GENERATION_PROFILE+x}" != x ]; then
    echo "PREVIOUS_GENERATION_PROFILE is unset — run snapshot_current_profile.sh before composing" >&2
    exit 1
  fi
  doc="$(jq -n \
    --arg profileId "${PROFILE_ID}" --arg network "${NETWORK}" --arg ver "${ver}" \
    --arg sha "${SHA}" --arg now "${NOW}" --argjson shared "${SHARED}" \
    --arg previous "${PREVIOUS_GENERATION_PROFILE:-}" \
    '{profileId: $profileId, network: $network, publishedAt: $now,
      shared: ($shared + {previousGenerationProfile: (if $previous == "" then null else $previous end)}), current: $ver,
      versions: {($ver): {schemaVersion: "1", gitSha: $sha, deployedAt: $now}}}')"
  echo "entry: new version ${ver} for ${SHA:0:8}"
fi

save_profile_version() {
  doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
  mkdir -p "${OUT_DIR}"
  echo "${doc}" | jq . > "${OUT_FILE}"
}
