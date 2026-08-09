#!/usr/bin/env bash
# Roll a target's backend services onto a release and publish the deployment record.
# Verifies every image tag exists in the tier's ECR repo before touching ECS; rolls each
# service via ecs-roll.sh (which waits for stability); then records the live tag + digest
# under <ssmPrefix>/facts/backend/<service>/. A roll ecs-roll.sh skipped (task def not
# created yet) records nothing.
#
# Usage: backend-roll.sh <target> <release-sha> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
SHA="${2:?release sha required}"
REQUESTED="${3:-}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
export AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"

fact() { aws ssm get-parameter --name "${SSM_PREFIX}/facts/$1" --query Parameter.Value --output text; }
ECR_URL="$(fact backend/ecr-url)"
CLUSTER="$(fact backend/cluster)"
NAME_PREFIX="${CLUSTER%-cluster}"
REPO_NAME="${ECR_URL##*/}"

NAMES="$("${HERE}/backend-services.sh" "${TARGET_FILE}" "${REQUESTED}")"

image_digest() {
  aws ecr describe-images --repository-name "${REPO_NAME}" \
    --image-ids imageTag="$1" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null
}

# Verify the whole release before rolling anything.
for svc in ${NAMES}; do
  img="$(jq -r --arg s "${svc}" '.backend.services[$s].image' "${TARGET_FILE}")"
  image_digest "${img}-${SHA}" >/dev/null ||
    { echo "image ${REPO_NAME}:${img}-${SHA} not found — build it first (backend deploy --build-only, or CI)" >&2; exit 1; }
done

for svc in ${NAMES}; do
  img="$(jq -r --arg s "${svc}" '.backend.services[$s].image' "${TARGET_FILE}")"
  kind="$(jq -r --arg s "${svc}" '.backend.services[$s].kind' "${TARGET_FILE}")"
  tag="${img}-${SHA}"

  "${HERE}/ecs-roll.sh" "${CLUSTER}" "${NAME_PREFIX}-${svc}" "${ECR_URL}:${tag}" "${kind}"

  # Mirrors ecs-roll.sh's first-bring-up guard: a skipped roll must not claim a record.
  aws ecs describe-task-definition --task-definition "${NAME_PREFIX}-${svc}" >/dev/null 2>&1 || continue

  digest="$(image_digest "${tag}")"
  aws ssm put-parameter --name "${SSM_PREFIX}/facts/backend/${svc}/tag" \
    --type String --value "${tag}" --overwrite >/dev/null
  aws ssm put-parameter --name "${SSM_PREFIX}/facts/backend/${svc}/digest" \
    --type String --value "${digest}" --overwrite >/dev/null
  echo "recorded ${svc}: ${tag} (${digest})"
done
