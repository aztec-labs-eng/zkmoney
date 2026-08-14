#!/usr/bin/env bash
# Roll a target's backend services. Every image tag is verified present in ECR before ECS is
# touched, so a partial build fails before it can produce a partial roll. Each service is rolled by
# ecs-roll.sh, which waits for stability.
#
# Usage: backend-roll.sh <target> <full-source-commit> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
SOURCE_COMMIT="${2:?full source commit required}"
SHA="${SOURCE_COMMIT:0:8}"
REQUESTED="${3:-}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

{ read -r ECR_URL; read -r CLUSTER; } < <(
  "${HERE}/read-ssm-facts.sh" "${TARGET}" backend/ecr-url backend/cluster
)
NAME_PREFIX="${CLUSTER%-cluster}"
REPO_NAME="${ECR_URL##*/}"

SERVICES="$("${HERE}/backend-services.sh" "${TARGET}" "${REQUESTED}")"

image_digest() {
  aws ecr describe-images --repository-name "${REPO_NAME}" \
    --image-ids imageTag="$1" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null
}

for svc in ${SERVICES}; do
  image_digest "${svc}-${SHA}" >/dev/null ||
    { echo "image ${REPO_NAME}:${svc}-${SHA} not found — build it first (backend deploy --build-only, or CI)" >&2; exit 1; }
done

for svc in ${SERVICES}; do
  kind="$(jq -r --arg s "${svc}" '.[$s].kind // "service"' packages/backend/images.json)"
  "${HERE}/ecs-roll.sh" "${CLUSTER}" "${NAME_PREFIX}-${svc}" "${ECR_URL}:${svc}-${SHA}" "${kind}"
done
