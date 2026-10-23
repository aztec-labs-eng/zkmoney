#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."
ACTION="${1:?snapshot, validate, or publish required}"
source "${HERE}/target-env.sh" "${2:?target required}"
[ -n "${TARGET_INSTALLATION}" ] || exit 0
DIRECTORY="${MANIFEST_DIR:-packages/backend/config-service/profiles}"
mkdir -p "${DIRECTORY}"
SNAPSHOT="${DIRECTORY}/${TARGET_PROFILE_PREFIX}.release-etag"
BUCKET="$("${HERE}/read-ssm-facts.sh" "${TARGET}" deploy/state-bucket)"
KEY="releases/current.json"
ERR="$(mktemp)"
trap 'rm -f "${ERR}"' EXIT

if [ "${ACTION}" = snapshot ]; then
  if etag="$(aws s3api head-object --bucket "${BUCKET}" --key "${KEY}" --query ETag --output text 2>"${ERR}")"; then
    printf '%s\n' "${etag}" > "${SNAPSHOT}"
  elif grep -qE 'NoSuchKey|Not Found|404' "${ERR}"; then
    printf 'ABSENT\n' > "${SNAPSHOT}"
  else
    cat "${ERR}" >&2; exit 1
  fi
  exit 0
fi
[[ "${ACTION}" = validate || "${ACTION}" = publish ]] || { echo "Unknown release action" >&2; exit 1; }
PROFILE="${DIRECTORY}/${TARGET_PROFILE_PREFIX}-${MANIFEST_AZTEC_VERSION}.json"
BUILD=packages/web-wallet/dist/deployment-build.json
[ -f "${BUILD}" ] || { echo "Named release publication requires its verified wallet build" >&2; exit 1; }
[ -f "${SNAPSHOT}" ] || { echo "Release pointer was not captured before deployment" >&2; exit 1; }
RECORD="${DIRECTORY}/${TARGET_PROFILE_PREFIX}.release.json"
IMAGES="${DIRECTORY}/${TARGET_PROFILE_PREFIX}.images.json"
ECR_URL="$("${HERE}/read-ssm-facts.sh" "${TARGET}" backend/ecr-url)"
SERVICES="$("${HERE}/backend-services.sh" "${TARGET}")"
printf '{}\n' > "${IMAGES}"
CLUSTER="$("${HERE}/read-ssm-facts.sh" "${TARGET}" backend/cluster)"
for service in ${SERVICES}; do
  definition="${TARGET_RESOURCE_PREFIX}-${service}"
  kind="$(jq -r --arg service "${service}" '.[$service].kind // "service"' packages/backend/images.json)"
  if [ "${kind}" = service ]; then
    definition="$(aws ecs describe-services --cluster "${CLUSTER}" --services "${definition}" \
      --query 'services[0].taskDefinition' --output text)"
  fi
  image="$(aws ecs describe-task-definition --task-definition "${definition}" \
    --query 'taskDefinition.containerDefinitions[0].image' --output text)"
  [[ "${image}" = "${ECR_URL}:"* ]] || { echo "Unexpected backend image repository" >&2; exit 1; }
  image_digest="$(aws ecr describe-images --repository-name "${ECR_URL##*/}" --image-ids "imageTag=${image##*:}" \
    --query 'imageDetails[0].imageDigest' --output text)"
  jq --arg service "${service}" --arg image "${image}" --arg digest "${image_digest}" \
    '. + {($service): {image: $image, digest: $digest}}' "${IMAGES}" > "${IMAGES}.tmp"
  mv "${IMAGES}.tmp" "${IMAGES}"
done
node packages/tooling/deployment-control/src/cli.ts record "${TARGET}" "${PROFILE}" \
  packages/web-wallet/dist "${IMAGES}" > "${RECORD}"
[ "${ACTION}" != validate ] || exit 0
DIGEST="$(jq -r .sha256 "${RECORD}")"
if ! aws s3api put-object --bucket "${BUCKET}" --key "releases/${DIGEST}.json" \
  --body "${RECORD}" --if-none-match '*' --content-type application/json >/dev/null 2>"${ERR}"; then
  grep -qE 'PreconditionFailed|412' "${ERR}" || { cat "${ERR}" >&2; exit 1; }
  STORED="${RECORD}.stored"
  aws s3api get-object --bucket "${BUCKET}" --key "releases/${DIGEST}.json" "${STORED}" >/dev/null
  cmp -s "${STORED}" "${RECORD}" || { echo "Release record digest collision or corrupt stored object" >&2; exit 1; }
fi
expected="$(cat "${SNAPSHOT}")"
guard=(--if-match "${expected}")
[ "${expected}" != ABSENT ] || guard=(--if-none-match '*')
aws s3api put-object --bucket "${BUCKET}" --key "${KEY}" --body "${RECORD}" \
  "${guard[@]}" --content-type application/json >/dev/null
echo "Recorded ${TARGET} ${MANIFEST_AZTEC_VERSION}: ${DIGEST}"
