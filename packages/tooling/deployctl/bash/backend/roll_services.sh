#!/usr/bin/env bash
# Roll a target's backend services. Every image tag is verified present in ECR before ECS is
# touched, so a partial build fails before it can produce a partial roll. Each service is rolled by
# roll_ecs_service.sh, which waits for stability; the services roll concurrently, so one failing service
# no longer stops the others from rolling.
#
# A service that declares a migration entry in images.json has its DB migrations applied as part of
# its own roll, before the service is updated — unless nothing under its migrations directory has
# changed since the revision it is running.
#
# Usage: roll_services.sh <target> <full-source-commit> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYCTL="$(cd "${HERE}/../.." && pwd)"
cd "${DEPLOYCTL}/../../.."

TARGET="${1:?target required}"
SOURCE_COMMIT="${2:?full source commit required}"
SHA="${SOURCE_COMMIT}"
REQUESTED="${3:-}"

source "${DEPLOYCTL}/bash/lib/target_common.sh"
load_target_env "${TARGET}"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

{ read -r ECR_URL; read -r CLUSTER; } < <(
  "${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" backend/ecr-url backend/cluster
)
NAME_PREFIX="${TARGET_RESOURCE_PREFIX}"
REPO_NAME="${ECR_URL##*/}"

SERVICES="$("${HERE}/list_services.sh" "${TARGET}" "${REQUESTED}")"
[ -n "${SERVICES}" ] || { echo "${TARGET} runs no backend services" >&2; exit 1; }

image_digest() {
  aws ecr describe-images --repository-name "${REPO_NAME}" \
    --image-ids imageTag="$1" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null
}

for svc in ${SERVICES}; do
  image_digest "${svc}-${SHA}" >/dev/null ||
    { echo "image ${REPO_NAME}:${svc}-${SHA} not found — build it first (deployctl backend prepare)" >&2; exit 1; }
done

# Concurrent: the services are independent, and serially each one costs a full stability wait
# (roll_ecs_service.sh caps at 10 min). Output is buffered per service so the logs stay readable.
log_dir="$(mktemp -d)"
trap 'rm -rf "${log_dir}"' EXIT
pids=() rolled=()

for svc in ${SERVICES}; do
  kind="$(jq -r --arg s "${svc}" '.[$s].kind // "service"' packages/backend/images.json)"
  migrate="$(jq -r --arg s "${svc}" '.[$s].migrations // ""' packages/backend/images.json)"
  migrations_dir="$(jq -r --arg s "${svc}" '.[$s].migrationsDir // ""' packages/backend/images.json)"
  "${HERE}/roll_ecs_service.sh" "${CLUSTER}" "${NAME_PREFIX}-${svc}" "${ECR_URL}:${svc}-${SHA}" "${kind}" "${migrate}" "${migrations_dir}" \
    >"${log_dir}/${svc}.log" 2>&1 &
  pids+=("$!")
  rolled+=("${svc}")
done

failed=""
for i in "${!pids[@]}"; do
  rc=0
  wait "${pids[$i]}" || rc=$?
  cat "${log_dir}/${rolled[$i]}.log"
  [ "${rc}" -eq 0 ] || failed="${failed} ${rolled[$i]}"
done

[ -z "${failed}" ] || { echo "::error::roll failed for:${failed}" >&2; exit 1; }

# Token table migrations must finish before the sender's code is published.
if [[ ",${SERVICES//$'\n'/,}," == *,zkmoney-api,* ]]; then
  bash "${HERE}/publish_push_sender.sh" "${TARGET}"
fi
