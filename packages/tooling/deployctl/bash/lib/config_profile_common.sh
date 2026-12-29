#!/usr/bin/env bash
# The config-service profile store of one target on rollup generation $MANIFEST_AZTEC_VERSION. It
# holds one document per published version, profiles/<generation>/<x.y.z>.json (a complete profile
# whose only entry is that version, naming itself as `current`), and profiles/<generation>/current.json
# beside them: a byte copy of the promoted one, the document every follower fetches. The compose
# scripts write only the local $OUT_FILE; publish_config_profile.sh is the single store write per
# deploy, so a failed layer can never leave a torn document in the store.
#
# Usage: source bash/lib/config_profile_common.sh; load_config_profile <target>; read_store_facts

source "$(dirname "${BASH_SOURCE[0]}")/target_common.sh"
READ_SSM_FACTS="${READ_SSM_FACTS_BIN:-${DEPLOYCTL}/bash/shared/read_ssm_facts.sh}"

# Loads the target and the store's names; moves the shell to the repository root.
load_config_profile() { # <target>
  cd "${DEPLOYCTL}/../../.." || exit 1
  load_target_env "$1"
  NETWORK="$(jq -r .network "${TARGET_FILE}")"
  SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
  GENERATION="${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset — cannot publish}"
  # V5 starts the supported profile history.
  ORIGIN_GENERATION=5
  PROFILE_ID="${TARGET_PROFILE_PREFIX}-${GENERATION}"
  SHARED="$(jq -ec '{l1ChainId: (.l1ChainId | numbers)} + (.shared | objects)' "${TARGET_FILE}")" ||
    { echo "no l1ChainId or shared block in ${TARGET_FILE}" >&2; exit 1; }
  STORE_PREFIX="profiles/${GENERATION}"
  CURRENT_KEY="${STORE_PREFIX}/current.json"
  LEGACY_KEY="profiles/${PROFILE_ID}.json"
  OUT_DIR="${MANIFEST_DIR:-packages/backend/config-service/profiles}"
  OUT_FILE="${OUT_DIR}/${PROFILE_ID}.json"
  NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

# Sets CS_BUCKET and CS_DISTRIBUTION; both are NONE on a tier without the config service.
read_store_facts() {
  { read -r CS_BUCKET; read -r CS_DISTRIBUTION; } < <(
    "${READ_SSM_FACTS}" -o "${TARGET}" config-service/bucket config-service/distribution-id
  )
}

version_key() { echo "${STORE_PREFIX}/$1.json"; }

oxide_manifest_entries() {
  local cli="${DEPLOYCTL}/../../core/dist/oxide/manifestEntriesCli.js"
  [ -f "${cli}" ] || { echo "oxide manifest parser is not built — run pnpm build:core" >&2; return 1; }
  node "${cli}"
}

# stdin { manifest, portal, portals?, holdings?, holdingCopy?, invest?, investCopy? }; each reason
# the pinned deployment cannot carry them, or a listed holding or asset has no words, on stderr.
profile_holdings_problems() {
  local cli="${DEPLOYCTL}/../../core/dist/oxide/profileHoldingsCli.js"
  [ -f "${cli}" ] || { echo "profile holdings check is not built — run pnpm build:core" >&2; return 1; }
  node "${cli}"
}

# Fetch one key into $2. 0 = fetched, 1 = no such object; anything else is fatal — basing on a
# skeleton because of a transient read error would publish a second version for a commit that
# already has one.
fetch_key() {
  local key="$1" err; err="$(mktemp)"
  if aws s3api get-object --bucket "${CS_BUCKET}" --key "${key}" "$2" >/dev/null 2>"${err}"; then
    rm -f "${err}"; return 0
  fi
  grep -q NoSuchKey "${err}" || {
    echo "cannot read s3://${CS_BUCKET}/${key}: $(cat "${err}")" >&2
    rm -f "${err}"; exit 1
  }
  rm -f "${err}"; return 1
}

# HEAD one key and print its JSON (ETag, Metadata). 0 = present, 1 = absent, 2 = failed (reason on
# stderr). Callers run inside $(...) too often for exit to be the failure path.
head_key() {
  local err; err="$(mktemp)"
  if aws s3api head-object --bucket "${CS_BUCKET}" --key "$1" --output json 2>"${err}"; then
    rm -f "${err}"; return 0
  fi
  if grep -qE 'Not Found|NoSuchKey|404' "${err}"; then rm -f "${err}"; return 1; fi
  echo "cannot stat s3://${CS_BUCKET}/$1: $(cat "${err}")" >&2
  rm -f "${err}"; return 2
}

# Version ids published under this generation, one per line. Only well-formed x.y.z keys count;
# current.json and anything hand-placed under the prefix are not versions. Capture it as a plain
# assignment so a listing failure aborts the script (set -e) instead of reading as "no versions".
list_versions() {
  local out
  out="$(aws s3api list-objects-v2 --bucket "${CS_BUCKET}" --prefix "${STORE_PREFIX}/" --output json)" ||
    { echo "cannot list s3://${CS_BUCKET}/${STORE_PREFIX}/" >&2; exit 2; }
  jq -r --arg p "${STORE_PREFIX}/" '(.Contents // [])[].Key | ltrimstr($p)
    | select(test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.json$")) | rtrimstr(".json")' <<< "${out}"
}

# Of the versions on stdin, the one whose object records $SHA as its commit; empty when none does.
store_version_for_sha() {
  local ver meta rc
  while read -r ver; do
    [ -n "${ver}" ] || continue
    rc=0; meta="$(head_key "$(version_key "${ver}")")" || rc=$?
    case "${rc}" in
      0) [ "$(jq -r '.Metadata.gitsha // empty' <<< "${meta}")" = "${SHA}" ] && { echo "${ver}"; return 0; } ;;
      1) ;;
      *) exit 2 ;;
    esac
  done
  return 0
}

# One minor past the highest of the versions on stdin; 0.1.0 when there are none.
next_version() {
  local last major minor
  last="$(jq -R 'select(length > 0)' | jq -rs 'if length == 0 then empty else max_by(split(".") | map(tonumber)) end')"
  [ -n "${last}" ] || { echo "0.1.0"; return 0; }
  IFS=. read -r major minor _ <<< "${last}"
  echo "${major}.$((minor + 1)).0"
}

# Called when the generation prefix is empty. A legacy single-document store means this tier was
# never exploded into the layout: publishing beside it would orphan the history there and hand out
# version ids that document already uses.
assert_migrated() {
  local rc=0
  head_key "${LEGACY_KEY}" >/dev/null || rc=$?
  [ "${rc}" -ne 1 ] || return 0
  [ "${rc}" -eq 0 ] || exit 1
  cat >&2 <<MSG
s3://${CS_BUCKET} holds the legacy ${LEGACY_KEY} but nothing under ${STORE_PREFIX}/ — migrate the store first:
  aws s3 cp "s3://${CS_BUCKET}/${LEGACY_KEY}" "/tmp/${PROFILE_ID}.json"
  pnpm --dir packages/backend/config-service publish:profile -- --profile "/tmp/${PROFILE_ID}.json" \\
    --generation "${GENERATION}" --bucket "${CS_BUCKET}" --distribution "${CS_DISTRIBUTION}" --no-stamp
MSG
  exit 1
}

sha_ver() { # version key carrying $SHA in the doc on stdin, or empty
  jq -r --arg sha "${SHA}" \
    '.versions | to_entries | map(select(.value.gitSha == $sha)) | (first // empty) | .key // empty'
}

# Sets `doc` and `ver` to the version commit $SHA composes into: the local $OUT_FILE when it already
# carries $SHA; else the store's version for $SHA, updated in place; else a fresh skeleton under a
# version one minor past the highest in the store.
open_config_profile_version() {
  local versions base
  doc="" ver=""
  if [ -f "${OUT_FILE}" ]; then ver="$(sha_ver < "${OUT_FILE}")"; fi
  if [ -n "${ver}" ]; then
    doc="$(cat "${OUT_FILE}")"
    echo "base: local ${OUT_FILE} (continuing ${SHA:0:8} as ${ver})"
    return 0
  fi
  ver="0.1.0"
  if [ "${CS_BUCKET}" != NONE ]; then
    # Plain assignments: a listing or stat failure aborts here rather than allocating a second
    # version for a commit that already has one.
    versions="$(list_versions)"
    ver="$(store_version_for_sha <<< "${versions}")"
    if [ -n "${ver}" ]; then
      base="$(mktemp)"
      fetch_key "$(version_key "${ver}")" "${base}" ||
        { rm -f "${base}"; echo "$(version_key "${ver}") vanished between listing and reading it" >&2; exit 1; }
      doc="$(cat "${base}")"
      rm -f "${base}"
      echo "base: s3://${CS_BUCKET}/$(version_key "${ver}") — ${ver} already carries ${SHA:0:8}, updating in place"
      return 0
    fi
    [ -n "${versions}" ] || assert_migrated
    ver="$(next_version <<< "${versions}")"
    [ "${PREVIOUS_GENERATION_PROFILE+x}" = x ] ||
      { echo "PREVIOUS_GENERATION_PROFILE is unset — run snapshot_config_profile.sh before composing" >&2; exit 1; }
  fi
  doc="$(jq -n \
    --arg profileId "${PROFILE_ID}" --arg network "${NETWORK}" --arg ver "${ver}" \
    --arg sha "${SHA}" --arg now "${NOW}" --argjson shared "${SHARED}" \
    --arg previous "${PREVIOUS_GENERATION_PROFILE:-}" \
    '{profileId: $profileId, network: $network, publishedAt: $now,
      shared: ($shared + {previousGenerationProfile: (if $previous == "" then null else $previous end)}), current: $ver,
      versions: {($ver): {schemaVersion: "1", gitSha: $sha, deployedAt: $now}}}')"
  echo "entry: new version ${ver} for ${SHA:0:8}"
}

save_config_profile_version() {
  doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
  mkdir -p "${OUT_DIR}"
  echo "${doc}" | jq . > "${OUT_FILE}"
}
