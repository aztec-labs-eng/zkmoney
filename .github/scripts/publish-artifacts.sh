#!/usr/bin/env bash
# Prepare and publish the artifact-history release paired with one config profile version.
#
#   publish-artifacts.sh preflight <target>
#       Proves the artifact base pins a present, byte-matching manifest whose blobs are all present,
#       before any tier mutation.
#   publish-artifacts.sh prepare <target> <full-sha>
#       Carries artifact history forward, adds this checkout's compiled classes, and pins the
#       generated manifest into the already-composed local profile.
#   publish-artifacts.sh publish <target> <full-sha>
#       Publishes the prepared blobs and manifest create-only. It never writes a profile pointer.
#
# Bootstrap accepts a missing current.json and carries any published artifact history forward.
# A profile without an artifact manifest pin has legacy classes to carry and is always refused.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ACTION="${1:?action required (preflight|prepare|publish)}"
TARGET="${2:?target required}"
case "${ACTION}" in preflight|prepare|publish) ;; *) echo "unknown action '${ACTION}' (preflight|prepare|publish)" >&2; exit 1 ;; esac
if [ "${ACTION}" = preflight ]; then
  SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}"
else
  SHA="${3:?full commit sha required}"
fi

source "$(dirname "${BASH_SOURCE[0]}")/target-env.sh" "${TARGET}"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
GENERATION="${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset — cannot publish artifacts}"
PROFILE_ID="${TARGET_PROFILE_PREFIX}-${GENERATION}"
STORE_PREFIX="profiles/${GENERATION}"
CURRENT_KEY="${STORE_PREFIX}/current.json"
OUT_DIR="${MANIFEST_DIR:-packages/backend/config-service/profiles}"
OUT_FILE="${OUT_DIR}/${PROFILE_ID}.json"
READ_SSM_FACTS="${READ_SSM_FACTS_BIN:-${HERE}/read-ssm-facts.sh}"
export AWS_REGION

# pnpm --dir runs the package's scripts from the package directory, so every path that crosses
# into it is made absolute here.
abspath() { case "$1" in /*) printf '%s\n' "$1" ;; *) printf '%s/%s\n' "${PWD}" "$1" ;; esac; }

sha256_file() {
  node -e 'const fs=require("fs"),c=require("crypto"); process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$1"
}

{ read -r CS_BUCKET; } < <("${READ_SSM_FACTS}" -o "${TARGET}" config-service/bucket)

fetch_key() {
  local key="$1" destination="$2" err
  err="$(mktemp)"
  if aws s3api get-object --bucket "${CS_BUCKET}" --key "${key}" "${destination}" >/dev/null 2>"${err}"; then
    rm -f "${err}"
    return 0
  fi
  grep -q NoSuchKey "${err}" || {
    echo "cannot read s3://${CS_BUCKET}/${key}: $(cat "${err}")" >&2
    rm -f "${err}"
    exit 1
  }
  rm -f "${err}"
  return 1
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
      echo "artifact base: ${CURRENT_KEY} is absent; a generation with no history deploys with BOOTSTRAP_GENERATION=true, a tier with legacy classes bootstraps its first manifest by hand" >&2
      return 1
    }
    profile_key="$(unpromoted_base_key)" || return 1
    if [ -z "${profile_key}" ]; then
      HAS_BASE=false
      echo "artifact base: none — ${STORE_PREFIX}/ is empty, ${PROFILE_ID}'s history starts with this deployment"
      return 0
    fi
    fetch_key "${profile_key}" "${profile_path}" || {
      echo "artifact base: ${profile_key} vanished after listing" >&2
      return 1
    }
  }
  profile_id="$(jq -er .profileId "${profile_path}")"
  [ "${profile_id}" = "${PROFILE_ID}" ] || {
    echo "artifact base: ${profile_key} identifies as ${profile_id}, expected ${PROFILE_ID}" >&2
    return 1
  }
  version="$(jq -er .current "${profile_path}")"
  if [ "${profile_key}" != "${CURRENT_KEY}" ]; then
    [ "${profile_key}" = "${STORE_PREFIX}/${version}.json" ] &&
      [ "$(jq -r '.versions | length' "${profile_path}")" = 1 ] || {
      echo "artifact base: ${profile_key} must contain only its named version" >&2
      return 1
    }
  fi
  pin="$(jq -r --arg ver "${version}" '.versions[$ver].artifactManifestSha256 // empty' "${profile_path}")"
  [ -n "${pin}" ] || {
    echo "artifact base: ${profile_key} version ${version} has no artifact manifest pin; bootstrap it before deploying another version" >&2
    return 1
  }
  key="artifacts/${GENERATION}/${version}.json"
  fetch_key "${key}" "${manifest_path}" || {
    echo "artifact base: ${key} is absent even though ${profile_key} pins it" >&2
    return 1
  }
  actual="$(sha256_file "${manifest_path}")"
  [ "${actual}" = "${pin}" ] || {
    echo "artifact base: ${profile_key} pins ${pin}, but ${key} hashes to ${actual}" >&2
    return 1
  }
  jq -e --arg profile "${PROFILE_ID}" --arg ver "${version}" '
    .schemaVersion == "1" and .profileId == $profile and .versionId == $ver
    and (.classes | type == "object" and length > 0)
  ' "${manifest_path}" >/dev/null || {
    echo "artifact base: ${key} does not identify as ${PROFILE_ID}/${version}" >&2
    return 1
  }
  echo "artifact base: ${PROFILE_ID}/${version} pins ${actual}"
}

# Every blob the base manifest carries must be present before any tier mutation. publish repeats
# the check, but by then infra and contracts have already moved.
check_blobs() {
  local manifest_path="$1" sha key err count=0
  err="$(mktemp)"
  while read -r sha; do
    key="artifacts/${GENERATION}/${sha}.json"
    aws s3api head-object --bucket "${CS_BUCKET}" --key "${key}" >/dev/null 2>"${err}" || {
      echo "artifact base: s3://${CS_BUCKET}/${key} is missing or unreadable: $(cat "${err}")" >&2
      rm -f "${err}"
      return 1
    }
    count=$((count + 1))
  done < <(jq -r '.classes[].artifact.sha256' "${manifest_path}" | sort -u)
  rm -f "${err}"
  echo "artifact base: ${count} carried blobs present"
}

if [ "${CS_BUCKET}" = NONE ]; then
  echo "publish-artifacts: config-service infra disabled for ${TARGET} — nothing to ${ACTION}"
  exit 0
fi

if [ "${ACTION}" = preflight ]; then
  previous_profile="$(mktemp)"
  previous_manifest="$(mktemp)"
  trap 'rm -f "${previous_profile}" "${previous_manifest}"' EXIT
  fetch_base "${previous_profile}" "${previous_manifest}"
  if [ "${HAS_BASE}" = true ]; then check_blobs "${previous_manifest}"; fi
  exit 0
fi

[ -f "${OUT_FILE}" ] || { echo "publish-artifacts: no composed profile at ${OUT_FILE}" >&2; exit 1; }
ver="$(jq -er --arg sha "${SHA}" '
  .versions | to_entries | map(select(.value.gitSha == $sha))
  | if length == 1 then .[0].key else error("profile must contain exactly one entry for this commit") end
' "${OUT_FILE}")"
[ "$(jq -r '.versions | length' "${OUT_FILE}")" = 1 ] && [ "$(jq -r .current "${OUT_FILE}")" = "${ver}" ] || {
  echo "publish-artifacts: ${OUT_FILE} must carry ${ver} as its only entry and current" >&2
  exit 1
}

if [ "${ACTION}" = prepare ]; then
  previous_profile="$(mktemp)"
  previous_manifest="$(mktemp)"
  trap 'rm -f "${previous_profile}" "${previous_manifest}"' EXIT
  fetch_base "${previous_profile}" "${previous_manifest}"
  prepare_args=(--profile "$(abspath "${OUT_FILE}")"
    --artifact-root "$(abspath packages/contracts/src/artifacts/target)")
  [ "${HAS_BASE}" != true ] ||
    prepare_args+=(--previous-profile "${previous_profile}" --previous-manifest "${previous_manifest}")
  pnpm --dir packages/backend/config-service --silent prepare:artifact-release -- "${prepare_args[@]}"
  exit 0
fi

artifact_manifest="${OUT_DIR}/artifact-release/${ver}.json"
artifact_blob_dir="${OUT_DIR}/artifact-release/${ver}"
[ -f "${artifact_manifest}" ] || {
  echo "publish-artifacts: profile ${ver} has no prepared manifest at ${artifact_manifest}" >&2
  exit 1
}
artifact_pin="$(jq -er --arg ver "${ver}" '.versions[$ver].artifactManifestSha256' "${OUT_FILE}")"
artifact_manifest_sha="$(sha256_file "${artifact_manifest}")"
[ "${artifact_pin}" = "${artifact_manifest_sha}" ] || {
  echo "publish-artifacts: profile pins ${artifact_pin}, but ${artifact_manifest} hashes to ${artifact_manifest_sha}" >&2
  exit 1
}
jq -e --arg profile "${PROFILE_ID}" --arg ver "${ver}" \
  '.profileId == $profile and .versionId == $ver' "${artifact_manifest}" >/dev/null || {
  echo "publish-artifacts: ${artifact_manifest} does not identify as ${PROFILE_ID}/${ver}" >&2
  exit 1
}
artifact_args=(--profile "$(abspath "${OUT_FILE}")" --generation "${GENERATION}" --bucket "${CS_BUCKET}"
  --no-stamp --artifact-manifest "$(abspath "${artifact_manifest}")" --artifacts-only)
while read -r artifact_sha; do
  artifact_blob="${artifact_blob_dir}/${artifact_sha}.json"
  [ ! -f "${artifact_blob}" ] || artifact_args+=(--artifact-blob "$(abspath "${artifact_blob}")")
done < <(jq -r '.classes[].artifact.sha256' "${artifact_manifest}" | sort -u)
pnpm --dir packages/backend/config-service --silent publish:profile -- "${artifact_args[@]}"
