#!/usr/bin/env bash
# Publishes the prepared class blobs and manifest of the profile version for <full-sha>,
# create-only. It never writes a profile pointer.
#
# Usage: publish_class_release.sh <target> <full-sha>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/class_release_common.sh"
load_class_release "${1:?target required}"
SHA="${2:?full commit sha required}"
ver="$(composed_version)"

artifact_manifest="${OUT_DIR}/artifact-release/${ver}.json"
artifact_blob_dir="${OUT_DIR}/artifact-release/${ver}"
[ -f "${artifact_manifest}" ] || {
  echo "artifacts: profile ${ver} has no prepared manifest at ${artifact_manifest}" >&2
  exit 1
}
artifact_pin="$(jq -er --arg ver "${ver}" '.versions[$ver].artifactManifestSha256' "${OUT_FILE}")"
artifact_manifest_sha="$(sha256_file "${artifact_manifest}")"
[ "${artifact_pin}" = "${artifact_manifest_sha}" ] || {
  echo "artifacts: profile pins ${artifact_pin}, but ${artifact_manifest} hashes to ${artifact_manifest_sha}" >&2
  exit 1
}
jq -e --arg profile "${PROFILE_ID}" --arg ver "${ver}" \
  '.profileId == $profile and .versionId == $ver' "${artifact_manifest}" >/dev/null || {
  echo "artifacts: ${artifact_manifest} does not identify as ${PROFILE_ID}/${ver}" >&2
  exit 1
}
artifact_args=(--profile "$(abspath "${OUT_FILE}")" --generation "${GENERATION}" --bucket "${CS_BUCKET}"
  --no-stamp --artifact-manifest "$(abspath "${artifact_manifest}")" --artifacts-only)
while read -r artifact_sha; do
  artifact_blob="${artifact_blob_dir}/${artifact_sha}.json"
  [ ! -f "${artifact_blob}" ] || artifact_args+=(--artifact-blob "$(abspath "${artifact_blob}")")
done < <(jq -r '.classes[].artifact.sha256' "${artifact_manifest}" | sort -u)
pnpm --dir packages/backend/config-service --silent publish:profile -- "${artifact_args[@]}"
