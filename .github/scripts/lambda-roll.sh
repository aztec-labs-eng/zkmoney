#!/usr/bin/env bash
# Roll one container-image Lambda onto a new image. There is no register/update split the way ECS
# has one — the function IS the deployment — so update-function-code is the whole roll.
#
# Usage: lambda-roll.sh <function-name> <new-image>

set -euo pipefail

FUNCTION="${1:?function name argument required}"
NEW_IMAGE="${2:?new-image argument required}"

# First bring-up pushes images before terraform creates the function, so an absent function is a
# skip rather than a failure — same contract as ecs-roll.sh.
if ! aws lambda get-function --function-name "${FUNCTION}" >/dev/null 2>&1; then
  echo "::warning::${FUNCTION} not found — skipping roll. Run 'terraform apply' to create it, then re-run."
  exit 0
fi

echo "Rolling ${FUNCTION} (lambda) → ${NEW_IMAGE}"

aws lambda update-function-code \
  --function-name "${FUNCTION}" \
  --image-uri "${NEW_IMAGE}" \
  --query 'FunctionName' \
  --output text

# update-function-code returns as soon as the request is accepted; the function keeps serving the
# old image until LastUpdateStatus leaves InProgress.
aws lambda wait function-updated-v2 --function-name "${FUNCTION}"

STATUS=$(aws lambda get-function-configuration --function-name "${FUNCTION}" \
  --query 'LastUpdateStatus' --output text)
if [ "${STATUS}" != "Successful" ]; then
  REASON=$(aws lambda get-function-configuration --function-name "${FUNCTION}" \
    --query 'LastUpdateStatusReason' --output text)
  echo "::error::${FUNCTION} update finished ${STATUS}: ${REASON}. Check /aws/lambda/${FUNCTION} in CloudWatch Logs."
  exit 1
fi

# The waiter settles on a rejected image too, so compare what the function carries against what we
# asked for rather than trusting the wait.
RUNNING=$(aws lambda get-function --function-name "${FUNCTION}" --query 'Code.ImageUri' --output text)
if [ "${RUNNING}" != "${NEW_IMAGE}" ]; then
  echo "::error::${FUNCTION} is on ${RUNNING}, not ${NEW_IMAGE} — the update did not take."
  exit 1
fi

echo "::notice::${FUNCTION} updated to ${NEW_IMAGE}"
