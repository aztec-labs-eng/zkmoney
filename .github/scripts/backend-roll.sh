#!/usr/bin/env bash
# Roll a tier's backend services onto a release and record what actually landed. Every image tag is
# verified present in the tier's ECR repo before ECS is touched, so a half-built release fails before
# it half-rolls. Each service is rolled by ecs-roll.sh (which waits for stability) and only then
# recorded against the full source commit. A roll ecs-roll.sh skipped (no task definition yet)
# records nothing — the release stays visibly incomplete.
#
# Usage: backend-roll.sh <env> <full-source-commit> [csv-services]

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

{ read -r ECR_URL; read -r CLUSTER; read -r TABLE; } < <(
  "${HERE}/read-ssm-facts.sh" "${ENV_NAME}" backend/ecr-url backend/cluster deployments/table-name
)
NAME_PREFIX="${CLUSTER%-cluster}"
REPO_NAME="${ECR_URL##*/}"

SERVICES="$("${HERE}/backend-services.sh" "${ENV_NAME}" "${REQUESTED}")"
SELECTED_CSV="$(echo "${SERVICES}" | paste -sd, -)"

# Fail before rolling if these services were never planned for this commit.
pnpm --dir packages/backend/config-service release -- check-backend \
  --env "${ENV_NAME}" --table "${TABLE}" --source-commit "${SOURCE_COMMIT}" --services "${SELECTED_CSV}"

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
  tag="${svc}-${SHA}"

  "${HERE}/ecs-roll.sh" "${CLUSTER}" "${NAME_PREFIX}-${svc}" "${ECR_URL}:${tag}" "${kind}"

  # Mirrors ecs-roll.sh's first-bring-up guard: a skipped roll must not claim a record.
  aws ecs describe-task-definition --task-definition "${NAME_PREFIX}-${svc}" >/dev/null 2>&1 || continue

  pnpm --dir packages/backend/config-service release -- record-backend \
    --env "${ENV_NAME}" --table "${TABLE}" --source-commit "${SOURCE_COMMIT}" \
    --service "${svc}" --image-tag "${tag}" --image-digest "$(image_digest "${tag}")"
  echo "recorded ${svc}: ${tag}"
done
