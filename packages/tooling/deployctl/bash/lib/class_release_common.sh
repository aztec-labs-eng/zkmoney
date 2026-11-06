#!/usr/bin/env bash
# The class release paired with each config profile version: the compiled contract classes the
# wallet loads, listed in a manifest the profile version pins by checksum, kept beside the profile
# store. Bootstrap accepts a missing current.json and carries any published history forward. A
# profile without a manifest pin has legacy classes to carry and is refused.
#
# Usage: source bash/lib/class_release_common.sh; load_class_release <target>

source "$(dirname "${BASH_SOURCE[0]}")/config_profile_common.sh"

# Loads the config profile store; exits 0 on a tier without the config service.
load_class_release() { # <target>
  load_config_profile "$1"
  read_store_facts
  [ "${CS_BUCKET}" != NONE ] || {
    echo "class release: config-service infra disabled for ${TARGET} — nothing to do"
    exit 0
  }
}

# pnpm --dir runs the package's scripts from the package directory, so every path that crosses
# into it is made absolute here.
abspath() { case "$1" in /*) printf '%s\n' "$1" ;; *) printf '%s/%s\n' "${PWD}" "$1" ;; esac; }

sha256_file() {
  node -e 'const fs=require("fs"),c=require("crypto"); process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$1"
}

# Same-commit retries retain their release; other commits carry the highest published history.
unpromoted_base_key() {
  local out versions candidate key meta
  out="$(aws s3api list-objects-v2 --bucket "${CS_BUCKET}" --prefix "${STORE_PREFIX}/" --output json)" ||
    { echo "cannot list s3://${CS_BUCKET}/${STORE_PREFIX}/" >&2; exit 1; }
  versions="$(jq -ce --arg prefix "${STORE_PREFIX}/" '
    (.Contents // []) | map(.Key | ltrimstr($prefix))
    | if all(.[]; test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.json$"))
      then map(rtrimstr(".json")) else error("unrecognized generation profile object") end
  ' <<< "${out}")" || return 1
  while read -r candidate; do
    key="${STORE_PREFIX}/${candidate}.json"
    meta="$(aws s3api head-object --bucket "${CS_BUCKET}" --key "${key}" --output json)" || return 1
    if [ "$(jq -r '.Metadata.gitsha // empty' <<< "${meta}")" = "${SHA}" ]; then
      echo "${key}"
      return 0
    fi
  done < <(jq -r '.[]' <<< "${versions}")
  jq -r --arg prefix "${STORE_PREFIX}/" '
    if length == 0 then empty
    else $prefix + max_by(split(".") | map(tonumber)) + ".json" end
  ' <<< "${versions}"
}

# Sets HAS_BASE and fetches the selected history into $1 and $2.
fetch_base() {
  local profile_path="$1" manifest_path="$2" profile_key="${CURRENT_KEY}" profile_id version pin key actual
  HAS_BASE=true
  fetch_key "${CURRENT_KEY}" "${profile_path}" || {
    [ "${BOOTSTRAP_GENERATION:-false}" = true ] || [ -n "${TARGET_DEPLOYMENT}" ] || {
      echo "class release base: ${CURRENT_KEY} is absent; a generation with no history deploys with BOOTSTRAP_GENERATION=true, a tier with legacy classes bootstraps its first manifest by hand" >&2
      return 1
    }
    profile_key="$(unpromoted_base_key)" || return 1
    if [ -z "${profile_key}" ]; then
      HAS_BASE=false
      echo "class release base: none — ${STORE_PREFIX}/ is empty, ${PROFILE_ID}'s history starts with this deployment"
      return 0
    fi
    fetch_key "${profile_key}" "${profile_path}" || {
      echo "class release base: ${profile_key} vanished after listing" >&2
      return 1
    }
  }
  profile_id="$(jq -er .profileId "${profile_path}")"
  [ "${profile_id}" = "${PROFILE_ID}" ] || {
    echo "class release base: ${profile_key} identifies as ${profile_id}, expected ${PROFILE_ID}" >&2
    return 1
  }
  version="$(jq -er .current "${profile_path}")"
  if [ "${profile_key}" != "${CURRENT_KEY}" ]; then
    [ "${profile_key}" = "${STORE_PREFIX}/${version}.json" ] &&
      [ "$(jq -r '.versions | length' "${profile_path}")" = 1 ] || {
      echo "class release base: ${profile_key} must contain only its named version" >&2
      return 1
    }
  fi
  pin="$(jq -r --arg ver "${version}" '.versions[$ver].artifactManifestSha256 // empty' "${profile_path}")"
  [ -n "${pin}" ] || {
    echo "class release base: ${profile_key} version ${version} has no artifact manifest pin; bootstrap it before deploying another version" >&2
    return 1
  }
  key="artifacts/${GENERATION}/${version}.json"
  fetch_key "${key}" "${manifest_path}" || {
    echo "class release base: ${key} is absent even though ${profile_key} pins it" >&2
    return 1
  }
  actual="$(sha256_file "${manifest_path}")"
  [ "${actual}" = "${pin}" ] || {
    echo "class release base: ${profile_key} pins ${pin}, but ${key} hashes to ${actual}" >&2
    return 1
  }
  jq -e --arg profile "${PROFILE_ID}" --arg ver "${version}" '
    .schemaVersion == "1" and .profileId == $profile and .versionId == $ver
    and (.classes | type == "object" and length > 0)
  ' "${manifest_path}" >/dev/null || {
    echo "class release base: ${key} does not identify as ${PROFILE_ID}/${version}" >&2
    return 1
  }
  echo "class release base: ${PROFILE_ID}/${version} pins ${actual}"
}

# The version $OUT_FILE composes for $SHA, which must be its only entry and its current.
composed_version() {
  [ -f "${OUT_FILE}" ] || { echo "class release: no composed profile at ${OUT_FILE}" >&2; exit 1; }
  local ver
  ver="$(jq -er --arg sha "${SHA}" '
    .versions | to_entries | map(select(.value.gitSha == $sha))
    | if length == 1 then .[0].key else error("profile must contain exactly one entry for this commit") end
  ' "${OUT_FILE}")" || exit 1
  [ "$(jq -r '.versions | length' "${OUT_FILE}")" = 1 ] && [ "$(jq -r .current "${OUT_FILE}")" = "${ver}" ] || {
    echo "class release: ${OUT_FILE} must carry ${ver} as its only entry and current" >&2
    exit 1
  }
  echo "${ver}"
}
