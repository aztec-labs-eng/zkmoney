#!/usr/bin/env bash
# ecs-roll.sh — Register a new ECS task definition revision and optionally
# update a long-lived ECS service to run it.
#
# This script absorbs the ~80 lines of duplicated bash that was inlined
# in deploy-backend-staging.yml (L379–460) and deploy-backend-prod.yml
# (L370–430). Both workflows are identical in this logic.
#
# Usage:
#   ecs-roll.sh <cluster> <service> <new-image> <kind>
#
# Arguments:
#   cluster   — ECS cluster name (e.g. obsidion-staging-cluster)
#   service   — ECS service / task-definition family name
#               (e.g. obsidion-staging-account-service)
#   new-image — Full ECR image URI with tag
#               (e.g. 012345678901.dkr.ecr.eu-west-2.amazonaws.com/obsidion-staging:account-service-abc12345)
#   kind      — "service"   → register + update-service + wait stable
#               "scheduled" → register only (EventBridge Scheduler resolves
#                             the family to LATEST on each fire)
#
# Requirements:
#   - AWS credentials already configured in the calling shell (OIDC or env vars)
#   - aws CLI v2 on PATH
#   - jq on PATH
#
# Exit codes:
#   0 — success (or first-bring-up skip with a warning)
#   1 — unexpected error

set -euo pipefail

CLUSTER="${1:?cluster argument required}"
SERVICE="${2:?service argument required}"
NEW_IMAGE="${3:?new-image argument required}"
KIND="${4:?kind argument required (service|scheduled)}"

if [[ "${KIND}" != "service" && "${KIND}" != "scheduled" ]]; then
  echo "::error::kind must be 'service' or 'scheduled', got '${KIND}'"
  exit 1
fi

# ── First-bring-up guard ─────────────────────────────────────────────────────
# On the very first deploy, the ECR push must happen before `terraform apply`
# creates the ECS task definition + service. Tolerate "not yet provisioned"
# with a clear warning so Terraform can run next and re-trigger the deploy.
if ! aws ecs describe-task-definition --task-definition "${SERVICE}" >/dev/null 2>&1; then
  echo "::warning::${SERVICE} task definition not found — skipping roll. Run 'terraform apply' to create it, then re-run this workflow."
  exit 0
fi

# For long-lived services (kind=service), also verify the service itself exists.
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

# ── Snapshot current task definition ────────────────────────────────────────
# Strip server-managed fields that register-task-definition rejects.
OLD=$(aws ecs describe-task-definition --task-definition "${SERVICE}" --query taskDefinition)
NEW_DEF=$(echo "${OLD}" | jq --arg image "${NEW_IMAGE}" '
  .containerDefinitions[0].image = $image
  | del(
      .taskDefinitionArn,
      .revision,
      .status,
      .requiresAttributes,
      .compatibilities,
      .registeredAt,
      .registeredBy,
      .enableFaultInjection
    )
')

# ── Register new revision ────────────────────────────────────────────────────
# Use a real temp file — AWS CLI v2 rejects piped stdin via file:// URI
# ("Invalid JSON received") even for valid JSON (reproduced on v2.34).
TD_FILE=$(mktemp)
echo "${NEW_DEF}" | jq -e . > "${TD_FILE}"
NEW_ARN=$(aws ecs register-task-definition \
  --cli-input-json "file://${TD_FILE}" \
  --query 'taskDefinition.taskDefinitionArn' \
  --output text)
rm -f "${TD_FILE}"
echo "Registered: ${NEW_ARN}"

# ── Scheduled task: registration is the entire deploy ───────────────────────
# EventBridge Scheduler resolves the task-def family to LATEST on each fire,
# so the next scheduled execution automatically picks up the new revision.
if [ "${KIND}" = "scheduled" ]; then
  echo "::notice::${SERVICE} task def registered (${NEW_ARN}). Next scheduled fire picks it up."
  exit 0
fi

# ── Service: update + wait stable ───────────────────────────────────────────
aws ecs update-service \
  --cluster "${CLUSTER}" \
  --service "${SERVICE}" \
  --task-definition "${NEW_ARN}" \
  --query 'service.serviceName' \
  --output text

# Default wait: up to 10 min (40 polls × 15s). For slow-boot services
# (PXE init, registry fetch) that's tight but usually sufficient.
# If you hit timeouts check /ecs/${SERVICE} CloudWatch log group for boot errors.
aws ecs wait services-stable \
  --cluster "${CLUSTER}" \
  --services "${SERVICE}"

echo "::notice::${SERVICE} stable on ${NEW_ARN}"
