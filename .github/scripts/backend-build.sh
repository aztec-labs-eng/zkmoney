#!/usr/bin/env bash
# Build + push a tier's backend service images under the same contract as the deploy workflows:
# <ecr-url>:<service>-<full-sha>, linux/amd64, registry buildcache unless the tier publishes the NONE
# sentinel. Build recipes live in packages/backend/images.json. The images COPY
# packages/contracts/src/artifacts, so contracts must be compiled first.
#
# Usage: backend-build.sh <target> <full-source-commit> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
SOURCE_COMMIT="${2:?full source commit required}"
SHA="${SOURCE_COMMIT}"
REQUESTED="${3:-}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

[ -d packages/contracts/src/artifacts/target ] ||
  { echo "no compiled contract artifacts — run scripts/build_contracts.sh first" >&2; exit 1; }

ECR_URL="$("${HERE}/read-ssm-facts.sh" "${TARGET}" backend/ecr-url)"
REGISTRY="${ECR_URL%%/*}"
REPO_NAME="${ECR_URL##*/}"
# The fact always exists. NONE means this tier deliberately owns no cache repository.
BUILDCACHE="$("${HERE}/read-ssm-facts.sh" "${TARGET}" backend/buildcache-url)"

ECR_ERR="$(mktemp)"
logged_in=false
metadata="$(mktemp)"
trap 'rm -f "${ECR_ERR}" "${metadata}"' EXIT
if [ -n "${DESIRED_REVISION:-}" ]; then
  [ "${TARGET}" = staging ] && [ "${REQUESTED}" = account-service ] && [ "${SOURCE_COMMIT}" = "${DESIRED_REVISION}" ] ||
    { echo "invalid desired image build scope" >&2; exit 1; }
  [[ "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]*$ ]] && [[ "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]*$ ]] ||
    { echo "desired image builds require a workflow attempt" >&2; exit 1; }
fi

for svc in $("${HERE}/backend-services.sh" "${TARGET}" "${REQUESTED}"); do
  dir="$(jq -r --arg s "${svc}" '.[$s].dir // empty' packages/backend/images.json)"
  entry="$(jq -r --arg s "${svc}" '.[$s].entry // empty' packages/backend/images.json)"
  max_bytes="$(jq -r --arg s "${svc}" '.[$s].maxBytes // empty' packages/backend/images.json)"
  [ -n "${dir}" ] && [ -n "${entry}" ] && [ -n "${max_bytes}" ] ||
    { echo "no build recipe for '${svc}' in packages/backend/images.json" >&2; exit 1; }

  # The source-derived tag is immutable, so a retry should reuse it instead of pushing it again.
  tag="${svc}-${SHA}"
  if [ -n "${DESIRED_REVISION:-}" ]; then
    tag="${tag}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
  fi
  if digest="$(aws ecr describe-images --repository-name "${REPO_NAME}" \
    --image-ids imageTag="${tag}" --query 'imageDetails[0].imageDigest' --output text 2>"${ECR_ERR}")"; then
    if [ -n "${DESIRED_REVISION:-}" ]; then
      echo "desired image attempt already exists; rerun the workflow to create fresh producer evidence" >&2
      exit 1
    fi
    echo "image ${ECR_URL}:${tag} already exists (${digest}); reusing"
    continue
  else
    describe_rc=$?
    if ! grep -q ImageNotFoundException "${ECR_ERR}"; then
      echo "failed to inspect image ${ECR_URL}:${tag}: $(cat "${ECR_ERR}")" >&2
      exit "${describe_rc}"
    fi
  fi

  if [ "${logged_in}" = false ]; then
    aws ecr get-login-password | docker login --username AWS --password-stdin "${REGISTRY}"
    logged_in=true
  fi

  cache_args=()
  if [ "${BUILDCACHE}" != NONE ]; then
    cache_args=(
      --cache-from "type=registry,ref=${BUILDCACHE}:${svc}"
      --cache-to "type=registry,ref=${BUILDCACHE}:${svc},mode=max,image-manifest=true,oci-mediatypes=true,compression=zstd,compression-level=3"
    )
  fi

  docker buildx build . \
    --file packages/backend/Dockerfile.service \
    --platform linux/amd64 \
    --provenance=false \
    --metadata-file "${metadata}" \
    --build-arg "SERVICE_DIR=${dir}" \
    --build-arg "ENTRY=${entry}" \
    --build-arg "MAX_BYTES=${max_bytes}" \
    --tag "${ECR_URL}:${tag}" \
    --push \
    ${cache_args[@]+"${cache_args[@]}"} # empty-array guard: macOS bash 3.2 + set -u
  if [ -n "${DESIRED_REVISION:-}" ]; then
    pushed_digest="$(aws ecr describe-images --repository-name "${REPO_NAME}" --image-ids imageTag="${tag}" --query 'imageDetails[0].imageDigest' --output text)"
    [ "${pushed_digest}" = "$(jq -r '."containerimage.digest"' "${metadata}")" ] ||
      { echo "pushed image digest does not match the build result" >&2; exit 1; }
    node .github/scripts/backend-image-evidence.mjs "${metadata}" "${ECR_URL}" backend-image-evidence.json
  fi
  echo "pushed ${ECR_URL}:${tag}"
done
