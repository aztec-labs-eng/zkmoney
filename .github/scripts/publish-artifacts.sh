#!/usr/bin/env bash
# Prepare and publish the artifact-history release paired with one config profile version.
#
#   publish-artifacts.sh preflight <target>
#       Proves current.json pins a present, byte-matching manifest before any tier mutation.
#   publish-artifacts.sh prepare <target> <full-sha>
#       Carries the promoted manifest forward, adds this checkout's compiled classes, and pins the
#       generated manifest into the already-composed local profile.
#   publish-artifacts.sh publish <target> <full-sha>
#       Publishes the prepared blobs and manifest create-only. It never writes a profile pointer.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ACTION="${1:?action required (preflight|prepare|publish)}"
TARGET="${2:?target required}"
case "${ACTION}" in preflight|prepare|publish) ;; *) echo "unknown action '${ACTION}' (preflight|prepare|publish)" >&2; exit 1 ;; esac
[ "${ACTION}" = preflight ] || SHA="${3:?full commit sha required}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
GENERATION="${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset — cannot publish artifacts}"
PROFILE_ID="${TARGET}-${GENERATION}"
STORE_PREFIX="profiles/${GENERATION}"
CURRENT_KEY="${STORE_PREFIX}/current.json"
OUT_DIR="${MANIFEST_DIR:-packages/backend/config-service/profiles}"
OUT_FILE="${OUT_DIR}/${PROFILE_ID}.json"
READ_SSM_FACTS="${READ_SSM_FACTS_BIN:-${HERE}/read-ssm-facts.sh}"
export AWS_REGION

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

fetch_base() {
  local profile_path="$1" manifest_path="$2" profile_id version pin key actual
  fetch_key "${CURRENT_KEY}" "${profile_path}" || {
    echo "artifact base: ${CURRENT_KEY} is absent; bootstrap the tier's first artifact manifest" >&2
    return 1
  }
  profile_id="$(jq -er .profileId "${profile_path}")"
  [ "${profile_id}" = "${PROFILE_ID}" ] || {
    echo "artifact base: ${CURRENT_KEY} identifies as ${profile_id}, expected ${PROFILE_ID}" >&2
    return 1
  }
  version="$(jq -er .current "${profile_path}")"
  pin="$(jq -r --arg ver "${version}" '.versions[$ver].artifactManifestSha256 // empty' "${profile_path}")"
  [ -n "${pin}" ] || {
    echo "artifact base: ${CURRENT_KEY} version ${version} has no artifact manifest pin; bootstrap it before deploying another version" >&2
    return 1
  }
  key="artifacts/${GENERATION}/${version}.json"
  fetch_key "${key}" "${manifest_path}" || {
    echo "artifact base: ${key} is absent even though ${CURRENT_KEY} pins it" >&2
    return 1
  }
  actual="$(node -e 'const fs=require("fs"),c=require("crypto"); process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "${manifest_path}")"
  [ "${actual}" = "${pin}" ] || {
    echo "artifact base: ${CURRENT_KEY} pins ${pin}, but ${key} hashes to ${actual}" >&2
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

if [ "${CS_BUCKET}" = NONE ]; then
  echo "publish-artifacts: config-service infra disabled for ${TARGET} — nothing to ${ACTION}"
  exit 0
fi

if [ "${ACTION}" = preflight ]; then
  previous_profile="$(mktemp)"
  previous_manifest="$(mktemp)"
  trap 'rm -f "${previous_profile}" "${previous_manifest}"' EXIT
  fetch_base "${previous_profile}" "${previous_manifest}"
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
  pnpm --dir packages/backend/config-service --silent prepare:artifact-release -- \
    --profile "${OUT_FILE}" \
    --previous-profile "${previous_profile}" \
    --previous-manifest "${previous_manifest}" \
    --artifact-root packages/contracts/src/artifacts/target \
    --generation "${GENERATION}"
  exit 0
fi

artifact_manifest="${OUT_DIR}/artifact-release/${ver}.json"
artifact_blob_dir="${OUT_DIR}/artifact-release/${ver}"
[ -f "${artifact_manifest}" ] || {
  echo "publish-artifacts: profile ${ver} has no prepared manifest at ${artifact_manifest}" >&2
  exit 1
}
artifact_pin="$(jq -er --arg ver "${ver}" '.versions[$ver].artifactManifestSha256' "${OUT_FILE}")"
artifact_manifest_sha="$(node -e 'const fs=require("fs"),c=require("crypto"); process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "${artifact_manifest}")"
[ "${artifact_pin}" = "${artifact_manifest_sha}" ] || {
  echo "publish-artifacts: profile pins ${artifact_pin}, but ${artifact_manifest} hashes to ${artifact_manifest_sha}" >&2
  exit 1
}
jq -e --arg profile "${PROFILE_ID}" --arg ver "${ver}" \
  '.profileId == $profile and .versionId == $ver' "${artifact_manifest}" >/dev/null || {
  echo "publish-artifacts: ${artifact_manifest} does not identify as ${PROFILE_ID}/${ver}" >&2
  exit 1
}
artifact_public_origin="$(node -e '
  const m=require(process.argv[1]);
  const origins=new Set(Object.values(m.classes).map(x => new URL(x.artifact.url).origin));
  if (origins.size !== 1) throw new Error("artifact manifest must use exactly one public origin");
  process.stdout.write([...origins][0]);
' "$(cd "$(dirname "${artifact_manifest}")" && pwd)/$(basename "${artifact_manifest}")")"
artifact_args=(--profile "${OUT_FILE}" --generation "${GENERATION}" --bucket "${CS_BUCKET}"
  --no-stamp --artifact-manifest "${artifact_manifest}"
  --public-origin "${artifact_public_origin}" --artifacts-only)
while read -r artifact_sha; do
  artifact_blob="${artifact_blob_dir}/${artifact_sha}.json"
  [ ! -f "${artifact_blob}" ] || artifact_args+=(--artifact-blob "${artifact_blob}")
done < <(jq -r '.classes[].artifact.sha256' "${artifact_manifest}" | sort -u)
pnpm --dir packages/backend/config-service --silent publish:profile -- "${artifact_args[@]}"
