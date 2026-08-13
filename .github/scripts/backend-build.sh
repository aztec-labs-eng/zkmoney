#!/usr/bin/env bash
# Build + push a tier's backend service images under the same contract as the deploy workflows:
# <ecr-url>:<service>-<sha8>, linux/amd64, registry buildcache only where the tier publishes a
# buildcache fact (prod builds from scratch, deterministic). Build recipes live in
# packages/backend/images.json. The images COPY packages/contracts/src/artifacts, so contracts
# must be compiled first.
#
# Usage: backend-build.sh <env> <full-source-commit> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ENV_NAME="${1:?environment required}"
SOURCE_COMMIT="${2:?full source commit required}"
SHA="${SOURCE_COMMIT:0:8}"
REQUESTED="${3:-}"

ENV_FILE="iac/deployment/envs/${ENV_NAME}.json"
[ -f "${ENV_FILE}" ] || { echo "unknown environment '${ENV_NAME}' (no ${ENV_FILE})" >&2; exit 1; }
AWS_REGION="$(jq -r .awsRegion "${ENV_FILE}")"
export AWS_REGION

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

ECR_URL="$("${HERE}/read-ssm-facts.sh" "${ENV_NAME}" backend/ecr-url)"
REGISTRY="${ECR_URL%%/*}"
# No buildcache fact = this tier builds from scratch on purpose.
BUILDCACHE="$("${HERE}/read-ssm-facts.sh" "${ENV_NAME}" backend/buildcache-url 2>/dev/null || true)"

aws ecr get-login-password | docker login --username AWS --password-stdin "${REGISTRY}"

for svc in $("${HERE}/backend-services.sh" "${ENV_NAME}" "${REQUESTED}"); do
  dir="$(jq -r --arg s "${svc}" '.[$s].dir // empty' packages/backend/images.json)"
  entry="$(jq -r --arg s "${svc}" '.[$s].entry // empty' packages/backend/images.json)"
  [ -n "${dir}" ] && [ -n "${entry}" ] ||
    { echo "no build recipe for '${svc}' in packages/backend/images.json" >&2; exit 1; }

  cache_args=()
  if [ -n "${BUILDCACHE}" ]; then
    cache_args=(
      --cache-from "type=registry,ref=${BUILDCACHE}:${svc}"
      --cache-to "type=registry,ref=${BUILDCACHE}:${svc},mode=max,image-manifest=true,oci-mediatypes=true,compression=zstd,compression-level=3,force-compression=true"
    )
  fi

  docker buildx build . \
    --file packages/backend/Dockerfile.service \
    --platform linux/amd64 \
    --provenance=false \
    --build-arg "SERVICE_DIR=${dir}" \
    --build-arg "ENTRY=${entry}" \
    --tag "${ECR_URL}:${svc}-${SHA}" \
    --push \
    ${cache_args[@]+"${cache_args[@]}"} # empty-array guard: macOS bash 3.2 + set -u
  echo "pushed ${ECR_URL}:${svc}-${SHA}"
done
