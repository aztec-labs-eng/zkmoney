#!/usr/bin/env bash
# Roll one ECS service onto a new image: register a task-def revision with the image
# patched, then update the service and wait for stability. A scheduled task has no
# service — the Scheduler resolves the family to LATEST on each fire, so registering
# the revision is the whole deploy.
#
# The whole roll is skipped when the revision it would register is identical to the one the service
# already runs. Otherwise a service that declares a migration entry (packages/backend/images.json)
# has it applied against the newly registered revision before the service is updated onto it,
# unless its migrations directory is unchanged since the revision the service is running.
#
# CONFIG_VERSION (env, optional) pins the config-profile version the new tasks resolve, covering
# the window before the promote moves `current` onto it. A profile follower's pin is rewritten on
# every roll — set from CONFIG_VERSION, dropped when it is unset — so a roll carrying no version
# cannot inherit a stale pin from the revision it copies. A changed pin is a changed definition,
# so it defeats the no-op skip below on its own.
#
# Usage: [FORCE_ROLL=1] roll_ecs_service.sh <cluster> <service> <new-image> <service|scheduled> [migrate-entry] [migrations-dir]

set -euo pipefail

CLUSTER="${1:?cluster argument required}"
SERVICE="${2:?service argument required}"
NEW_IMAGE="${3:?new-image argument required}"
KIND="${4:?kind argument required (service|scheduled)}"
MIGRATE_ENTRY="${5:-}"
MIGRATIONS_DIR="${6:-}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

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

# The family, not a revision: this resolves to whatever terraform last registered, so an env,
# secret, cpu or log change made outside this script is already folded into what we deploy.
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

# The server-managed fields register-task-definition rejects.
STRIP='del(.taskDefinitionArn, .revision, .status, .requiresAttributes,
           .compatibilities, .registeredAt, .registeredBy, .enableFaultInjection)'

# What the no-op comparison below compares: the stripped definition with `environment` and
# `secrets` ordered by name. jq -S sorts object keys but never arrays, and terraform can reorder
# those two lists without changing their meaning — which would otherwise read as a change and cost
# a redundant roll. Every other array (command, entryPoint, portMappings) keeps its order, where
# order carries meaning.
NORMALISE="${STRIP} | .containerDefinitions |= map(
    (if .environment then .environment |= sort_by(.name) else . end)
  | (if .secrets then .secrets |= sort_by(.name) else . end)
)"

NEW_DEF=$(jq --arg image "${NEW_IMAGE}" --arg pin "${PIN}" --arg follows "${FOLLOWS_PROFILE}" '
      .containerDefinitions[0].image = $image
      | (if $follows == "" then . else
          .containerDefinitions[0].environment =
            ((.containerDefinitions[0].environment // [] | map(select(.name != "CONFIG_VERSION")))
             + (if $pin == "" then [] else [{name: "CONFIG_VERSION", value: $pin}] end))
        end)
      | '"${STRIP}" <<<"${TD_JSON}")

# Nothing to deploy when the revision we would register is byte-identical to the one already
# running and the service is settled on it. Comparing whole definitions rather than the image alone
# is what makes terraform drift a roll; comparing image TAGS is enough because the ECR repo is
# immutable, so an equal tag is an equal digest. Migrations need no separate thought here — they
# ship inside the image, so an identical definition cannot carry a new one.
#
# FORCE_ROLL=1 rolls anyway, for restarting tasks without a code change.
if [ "${FORCE_ROLL:-}" != "1" ]; then
  if [ "${KIND}" = "service" ]; then
    SVC=$(aws ecs describe-services --cluster "${CLUSTER}" --services "${SERVICE}" \
      --query 'services[0]' --output json 2>/dev/null || echo null)
    CURRENT_TD=$(jq -r '.taskDefinition // ""' <<<"${SVC}")
    # The PRIMARY deployment by status, never deployments[0]: ECS documents no ordering, and an
    # ACTIVE deployment left over from a rollout in flight still reports its own COMPLETED. Reading
    # that one — while the service counts happen to line up mid-rollout — would call a live rollout
    # settled. A service with no PRIMARY yields empty and rolls.
    SETTLED=$(jq -r '
      if (.deployments // [] | map(select(.status == "PRIMARY")) | first | .rolloutState) == "COMPLETED"
         and .desiredCount != null and .desiredCount == .runningCount
      then "yes" else "no" end' <<<"${SVC}")
  else
    # A scheduled family has no service to settle; the Scheduler reads LATEST on each fire.
    CURRENT_TD="${SERVICE}"
    SETTLED=yes
  fi

  if [ -n "${CURRENT_TD:-}" ] && [ "${CURRENT_TD}" != None ] && [ "${SETTLED}" = yes ]; then
    CURRENT_DEF=$(aws ecs describe-task-definition --task-definition "${CURRENT_TD}" \
      --query taskDefinition 2>/dev/null | jq -Sc "${NORMALISE}" 2>/dev/null || true)
    if [ -n "${CURRENT_DEF}" ] &&
       [ "${CURRENT_DEF}" = "$(jq -Sc "${NORMALISE}" <<<"${NEW_DEF}")" ]; then
      echo "::notice::${SERVICE} already runs this exact task definition (${CURRENT_TD##*/}) — nothing to roll"
      exit 0
    fi
  fi
fi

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
# deployed and the schema is already there when the first new task boots. The task is a full
# Fargate cold start — image pull included — for a `SELECT` on a tier whose migrations have not
# moved, so it is gated on the directory actually having changed. The gate fails open.
if [ -n "${MIGRATE_ENTRY}" ]; then
  if [ -z "${MIGRATIONS_DIR}" ] ||
     "${HERE}/check_migrations_pending.sh" "${CLUSTER}" "${SERVICE}" "${NEW_IMAGE}" "${MIGRATIONS_DIR}"; then
    "${HERE}/run_db_migration.sh" "${CLUSTER}" "${SERVICE}" "${NEW_ARN}" "${MIGRATE_ENTRY}"
  fi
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
