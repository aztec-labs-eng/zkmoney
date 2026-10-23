#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SELECTION="${1:?target required}"
shift
source "${HERE}/target-env.sh" "${SELECTION}"
[ -n "${TARGET_INSTALLATION}" ] || exec "$@"
BUCKET="$("${HERE}/read-ssm-facts.sh" "${TARGET}" deploy/state-bucket)"
DOCUMENT="$(mktemp)"
trap 'rm -f "${DOCUMENT}"' EXIT
node -e 'console.log(JSON.stringify({owner: crypto.randomUUID(), startedAt: new Date().toISOString()}))' > "${DOCUMENT}"
KEY=contracts-lease.json
if ! etag="$(aws s3api put-object --bucket "${BUCKET}" --key "${KEY}" --body "${DOCUMENT}" \
  --if-none-match '*' --content-type application/json --query ETag --output text)"; then
  echo "Cannot acquire installation contract lease. Inspect s3://${BUCKET}/${KEY}; remove an abandoned lease only after confirming its owner stopped." >&2
  exit 1
fi
release() {
  aws s3api delete-object --bucket "${BUCKET}" --key "${KEY}" --if-match "${etag}" >/dev/null
  rm -f "${DOCUMENT}"
}
trap release EXIT
DEPLOY_CONTRACTS_LEASE_HELD=true "$@"
