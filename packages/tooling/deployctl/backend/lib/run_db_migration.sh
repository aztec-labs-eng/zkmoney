#!/usr/bin/env bash
# Apply one service's DB migrations as a one-off ECS task on the task-def revision that is about to
# be deployed, so the schema lands before any code that needs it boots. A non-zero exit fails the
# deploy with the service still on its previous revision.
#
# Usage: run_db_migration.sh <cluster> <service> <task-def-arn> <entry>

set -euo pipefail

CLUSTER="${1:?cluster argument required}"
SERVICE="${2:?service argument required}"
TASK_DEF="${3:?task-def arn argument required}"
ENTRY="${4:?migration entry argument required}"

# The service's own network placement: the runner reaches RDS only from those subnets and security
# groups, and the task definition already carries the role that reads DATABASE_URL out of SSM.
NETWORK=$(aws ecs describe-services --cluster "${CLUSTER}" --services "${SERVICE}" \
  --query 'services[0].networkConfiguration' --output json)
[ "${NETWORK}" != "null" ] ||
  { echo "::error::${SERVICE} has no networkConfiguration — cannot place the migration task" >&2; exit 1; }

CONTAINER=$(aws ecs describe-task-definition --task-definition "${TASK_DEF}" \
  --query 'taskDefinition.containerDefinitions[0].name' --output text)

# Mirrors the image's own CMD, with the migration entry in place of the service entry.
OVERRIDES=$(jq -cn --arg name "${CONTAINER}" --arg entry "${ENTRY}" \
  '{containerOverrides: [{name: $name, command: ["sh", "-c", "node --import tsx \($entry)"]}]}')

echo "Migrating ${SERVICE} (${ENTRY}) on ${TASK_DEF##*/}"

# FARGATE, never the cluster's FARGATE_SPOT weighting: an interrupted task can leave a migration
# half applied, and the minutes of spot saving are not worth that.
TASK_ARN=$(aws ecs run-task \
  --cluster "${CLUSTER}" \
  --task-definition "${TASK_DEF}" \
  --launch-type FARGATE \
  --network-configuration "${NETWORK}" \
  --overrides "${OVERRIDES}" \
  --started-by "db-migrate" \
  --query 'tasks[0].taskArn' --output text)

[ -n "${TASK_ARN}" ] && [ "${TASK_ARN}" != "None" ] ||
  { echo "::error::run-task started no task for ${SERVICE}" >&2; exit 1; }

# Caps at 10 min (100 polls x 6s), which is the same order as the roll's own stability wait.
aws ecs wait tasks-stopped --cluster "${CLUSTER}" --tasks "${TASK_ARN}"

EXIT_CODE=$(aws ecs describe-tasks --cluster "${CLUSTER}" --tasks "${TASK_ARN}" \
  --query 'tasks[0].containers[0].exitCode' --output text)

# A task killed before its container ran reports no exit code at all, which is a failure too.
if [ "${EXIT_CODE}" != "0" ]; then
  STOPPED=$(aws ecs describe-tasks --cluster "${CLUSTER}" --tasks "${TASK_ARN}" \
    --query 'tasks[0].stoppedReason' --output text)
  echo "::error::${SERVICE} migrations exited ${EXIT_CODE} (${STOPPED}) — see /ecs/${SERVICE} in CloudWatch Logs for task ${TASK_ARN##*/}. The service was left on its previous task definition." >&2
  exit 1
fi

echo "::notice::${SERVICE} migrations applied (task ${TASK_ARN##*/})"
