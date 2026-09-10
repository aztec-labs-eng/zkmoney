#!/usr/bin/env bash
# Roll one ECS service onto a new image: register a task-def revision with the image
# patched, then update the service and wait for stability. A scheduled task has no
# service — the Scheduler resolves the family to LATEST on each fire, so registering
# the revision is the whole deploy.
#
# A service that declares a migration entry (packages/backend/images.json) has it applied against
# the newly registered revision before the service is updated onto it.
#
# CONFIG_VERSION (env, optional) pins the config-profile version the new tasks resolve, covering
# the window before the promote moves `current` onto it. A profile follower's pin is rewritten on
# every roll — set from CONFIG_VERSION, dropped when it is unset — so a roll carrying no version
# cannot inherit a stale pin from the revision it copies.
#
# Usage: ecs-roll.sh <cluster> <service> <new-image> <service|scheduled> [migrate-entry]

set -euo pipefail

CLUSTER="${1:?cluster argument required}"
SERVICE="${2:?service argument required}"
NEW_IMAGE="${3:?new-image argument required}"
KIND="${4:?kind argument required (service|scheduled)}"
MIGRATE_ENTRY="${5:-}"

HERE="$(cd "$(dirname "$0")" && pwd)"

if [[ "${KIND}" != "service" && "${KIND}" != "scheduled" ]]; then
  echo "::error::kind must be 'service' or 'scheduled', got '${KIND}'"
  exit 1
fi

# First bring-up pushes images before terraform creates the services, so an absent
# task def is a skip, not a failure.
if ! aws ecs describe-task-definition --task-definition "${SERVICE}" >/dev/null 2>&1; then
  echo "::warning::${SERVICE} task definition not found — skipping roll. Run 'terraform apply' to create it, then re-run."
  exit 0
fi

if [ "${KIND}" = "service" ]; then
  STATUS=$(aws ecs describe-services \
    --cluster "${CLUSTER}" --services "${SERVICE}" \
    --query 'services[0].status' --output text 2>/dev/null || echo "MISSING")
  if [ "${STATUS}" != "ACTIVE" ]; then
    echo "::warning::${SERVICE} not ACTIVE (status=${STATUS}) — skipping roll. Run 'terraform apply' to create the service."
    exit 0
  fi
fi

echo "Rolling ${SERVICE} (${KIND}) → ${NEW_IMAGE}"

TD_JSON=$(aws ecs describe-task-definition --task-definition "${SERVICE}" --query taskDefinition)

has_env() {
  jq -e --arg n "$1" '.containerDefinitions[0].environment // [] | any(.name == $n)' \
    <<<"${TD_JSON}" >/dev/null
}

# CONFIG_PROFILE_URL is what marks a profile follower; nothing else reads the pin, so touching
# another service's environment would only churn its task definitions.
PIN="" FOLLOWS_PROFILE=""
if has_env CONFIG_PROFILE_URL; then
  FOLLOWS_PROFILE=1
  PIN="${CONFIG_VERSION:-}"
  if [ -n "${PIN}" ]; then
    echo "Pinning ${SERVICE} to config profile version ${PIN}"
  elif has_env CONFIG_VERSION; then
    echo "Dropping ${SERVICE}'s config profile pin — it follows current again"
  fi
fi

# The del() list is the server-managed fields register-task-definition rejects.
NEW_DEF=$(jq --arg image "${NEW_IMAGE}" --arg pin "${PIN}" --arg follows "${FOLLOWS_PROFILE}" '
      .containerDefinitions[0].image = $image
      | (if $follows == "" then . else
          .containerDefinitions[0].environment =
            ((.containerDefinitions[0].environment // [] | map(select(.name != "CONFIG_VERSION")))
             + (if $pin == "" then [] else [{name: "CONFIG_VERSION", value: $pin}] end))
        end)
      | del(
          .taskDefinitionArn, .revision, .status, .requiresAttributes,
          .compatibilities, .registeredAt, .registeredBy, .enableFaultInjection
        )
    ' <<<"${TD_JSON}")

# A real temp file, not file:///dev/stdin — AWS CLI v2 rejects piped stdin through
# the file:// URI with "Invalid JSON received" even for valid JSON.
TD_FILE=$(mktemp)
echo "${NEW_DEF}" | jq -e . > "${TD_FILE}"
NEW_ARN=$(aws ecs register-task-definition \
  --cli-input-json "file://${TD_FILE}" \
  --query 'taskDefinition.taskDefinitionArn' \
  --output text)
rm -f "${TD_FILE}"

if [ "${KIND}" = "scheduled" ]; then
  echo "::notice::${SERVICE} task def registered (${NEW_ARN}). Next scheduled fire picks it up."
  exit 0
fi

# Between the register and the update, so the migration runs on exactly the image about to be
# deployed and the schema is already there when the first new task boots.
if [ -n "${MIGRATE_ENTRY}" ]; then
  "${HERE}/db-migrate.sh" "${CLUSTER}" "${SERVICE}" "${NEW_ARN}" "${MIGRATE_ENTRY}"
fi

aws ecs update-service \
  --cluster "${CLUSTER}" \
  --service "${SERVICE}" \
  --task-definition "${NEW_ARN}" \
  --query 'service.serviceName' \
  --output text

# Waits up to 10 min (40 polls × 15s). On a timeout check /ecs/${SERVICE} in
# CloudWatch Logs for boot errors.
aws ecs wait services-stable --cluster "${CLUSTER}" --services "${SERVICE}"

# A circuit-breaker rollback settles into "stable" too, so the wait alone proves nothing — compare
# what the service RUNS against what we registered, or a rolled-back deploy reports success.
RUNNING=$(aws ecs describe-services \
  --cluster "${CLUSTER}" --services "${SERVICE}" \
  --query 'services[0].taskDefinition' --output text)
if [ "${RUNNING}" != "${NEW_ARN}" ]; then
  echo "::error::${SERVICE} is running ${RUNNING##*/}, not ${NEW_ARN##*/} — the deployment was rolled back. Check /ecs/${SERVICE} in CloudWatch Logs for boot errors."
  exit 1
fi

echo "::notice::${SERVICE} stable on ${NEW_ARN}"
