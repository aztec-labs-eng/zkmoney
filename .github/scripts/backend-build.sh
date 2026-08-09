#!/usr/bin/env bash
# Build + push a target's backend service images under the same contract as the deploy
# workflows: <ecr-url>:<image>-<sha>, linux/amd64, per-image registry buildcache where the
# target allows it (prod builds from scratch, deterministic). Image build recipes live in
# packages/backend/images.json. The images COPY packages/contracts/src/artifacts, so the
# contracts must be compiled first.
#
# Usage: backend-build.sh <target> <sha> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
SHA="${2:?sha required}"
REQUESTED="${3:-}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
BUILD_CACHE="$(jq -r .backend.buildCache "${TARGET_FILE}")"
export AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

ECR_URL="$(aws ssm get-parameter --name "${SSM_PREFIX}/facts/backend/ecr-url" \
  --query Parameter.Value --output text)"
REGISTRY="${ECR_URL%%/*}"

NAMES="$("${HERE}/backend-services.sh" "${TARGET_FILE}" "${REQUESTED}")"
IMAGES="$(for svc in ${NAMES}; do
  jq -r --arg s "${svc}" '.backend.services[$s].image' "${TARGET_FILE}"
done | sort -u)"

aws ecr get-login-password | docker login --username AWS --password-stdin "${REGISTRY}"

for img in ${IMAGES}; do
  dir="$(jq -r --arg i "${img}" '.[$i].dir // empty' packages/backend/images.json)"
  entry="$(jq -r --arg i "${img}" '.[$i].entry // empty' packages/backend/images.json)"
  [ -n "${dir}" ] && [ -n "${entry}" ] ||
    { echo "no build recipe for image '${img}' in packages/backend/images.json" >&2; exit 1; }

  cache_args=()
  if [ "${BUILD_CACHE}" = true ]; then
    cache_args=(
      --cache-from "type=registry,ref=${ECR_URL}-buildcache:${img}"
      --cache-to "type=registry,ref=${ECR_URL}-buildcache:${img},mode=max,image-manifest=true,oci-mediatypes=true,compression=zstd,compression-level=3,force-compression=true"
    )
  fi

  docker buildx build . \
    --file packages/backend/Dockerfile.service \
    --platform linux/amd64 \
    --provenance=false \
    --build-arg "SERVICE_DIR=${dir}" \
    --build-arg "ENTRY=${entry}" \
    --tag "${ECR_URL}:${img}-${SHA}" \
    --push \
    ${cache_args[@]+"${cache_args[@]}"} # empty-array guard: macOS bash 3.2 + set -u
  echo "pushed ${ECR_URL}:${img}-${SHA}"
done
