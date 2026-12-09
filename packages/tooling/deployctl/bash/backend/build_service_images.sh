#!/usr/bin/env bash
# Build + push a tier's backend service images under the same contract as the deploy workflows:
# <ecr-url>:<service>-<full-sha>, linux/amd64, registry buildcache unless the tier publishes the NONE
# sentinel. Build recipes live in packages/backend/images.json.
#
# Usage: build_service_images.sh <target> <full-source-commit> <context-dir> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYCTL="$(cd "${HERE}/../.." && pwd)"
cd "${DEPLOYCTL}/../../.."

TARGET="${1:?target required}"
SOURCE_COMMIT="${2:?full source commit required}"
SHA="${SOURCE_COMMIT}"
CONTEXT="${3:-}"
REQUESTED="${4:-}"

source "${DEPLOYCTL}/bash/lib/deploy_common.sh"
load_target_env "${TARGET}"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

if [ -n "${TARGET_DEPLOYMENT}" ] && [ "${REQUESTED}" = resolver-service ]; then
  SERVICES=resolver-service
  [ "$(git rev-parse HEAD)" = "${SOURCE_COMMIT}" ] || die "resolver source commit does not match HEAD"
else
  : "${CONTEXT:?image context directory required}"
  SERVICES="$("${HERE}/list_services.sh" "${TARGET}" "${REQUESTED}")"
fi
[ -n "${SERVICES}" ] || { echo "${TARGET} runs no backend services" >&2; exit 1; }

ECR_URL="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" backend/ecr-url)"
REGISTRY="${ECR_URL%%/*}"
REPO_NAME="${ECR_URL##*/}"
# The fact always exists. NONE means this tier deliberately owns no cache repository.
BUILDCACHE="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" backend/buildcache-url)"

ECR_ERR="$(mktemp)"
resolver_context=""
trap 'rm -f "${ECR_ERR}"; [ -z "${resolver_context}" ] || rm -rf "${resolver_context}"' EXIT
logged_in=false

for svc in ${SERVICES}; do
  dir="$(jq -r --arg s "${svc}" '.[$s].dir // empty' packages/backend/images.json)"
  entry="$(jq -r --arg s "${svc}" '.[$s].entry // empty' packages/backend/images.json)"
  max_bytes="$(jq -r --arg s "${svc}" '.[$s].maxBytes // empty' packages/backend/images.json)"
  dockerfile="$(jq -r --arg s "${svc}" '.[$s].dockerfile // "packages/backend/Dockerfile.service"' packages/backend/images.json)"
  target="$(jq -r --arg s "${svc}" '.[$s].target // empty' packages/backend/images.json)"
  [ -n "${dir}" ] && [ -n "${entry}" ] && [ -n "${max_bytes}" ] ||
    { echo "no build recipe for '${svc}' in packages/backend/images.json" >&2; exit 1; }

  # The source-derived tag is immutable, so a retry should reuse it instead of pushing it again.
  tag="${svc}-${SHA}"
  if digest="$(aws ecr describe-images --repository-name "${REPO_NAME}" \
    --image-ids imageTag="${tag}" --query 'imageDetails[0].imageDigest' --output text 2>"${ECR_ERR}")"; then
    echo "image ${ECR_URL}:${tag} already exists (${digest}); reusing"
    continue
  else
    describe_rc=$?
    if ! grep -q ImageNotFoundException "${ECR_ERR}"; then
      echo "failed to inspect image ${ECR_URL}:${tag}: $(cat "${ECR_ERR}")" >&2
      exit "${describe_rc}"
    fi
  fi

  if [ -n "${TARGET_DEPLOYMENT}" ] && [ "${svc}" = resolver-service ]; then
    require_clean_worktree
    resolver_context="$("${HERE}/freeze_image_context.sh" --verify-vendor)"
    [ "$(git rev-parse HEAD)" = "${SOURCE_COMMIT}" ] || die "HEAD changed while freezing the resolver image context"
    require_clean_worktree
    CONTEXT="${resolver_context}"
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

  target_args=()
  [ -n "${target}" ] && target_args=(--target "${target}")

  docker buildx build "${CONTEXT}" \
    --file "${CONTEXT}/${dockerfile}" \
    ${target_args[@]+"${target_args[@]}"} \
    --platform linux/amd64 \
    --provenance=false \
    --build-arg "SERVICE_DIR=${dir}" \
    --build-arg "ENTRY=${entry}" \
    --build-arg "MAX_BYTES=${max_bytes}" \
    --tag "${ECR_URL}:${tag}" \
    --push \
    ${cache_args[@]+"${cache_args[@]}"} # empty-array guard: macOS bash 3.2 + set -u
  echo "pushed ${ECR_URL}:${tag}"
done
