#!/usr/bin/env bash
# Uploads the push sender bundle. The function fact is NONE, or absent before the tier's first
# apply with it, until the tier enables the sender; either way there is nothing to publish.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYCTL="$(cd "${HERE}/../.." && pwd)"
cd "${DEPLOYCTL}/../../.."
TARGET="${1:?target required}"
source "${DEPLOYCTL}/bash/lib/target_common.sh"
load_target_env "${TARGET}"
FUNCTION="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" -o "${TARGET}" backend/push-sender-function)"
[ "${FUNCTION}" != NONE ] || exit 0

BUNDLE="packages/backend/zkmoney-api/dist/push-sender/index.mjs"
[ -f "${BUNDLE}" ] || {
  echo "no ${BUNDLE} — run deployctl backend prepare first" >&2
  exit 1
}
ZIP_DIR="$(mktemp -d)"
trap 'rm -rf "${ZIP_DIR}"' EXIT
zip -q -j "${ZIP_DIR}/push-sender.zip" "${BUNDLE}"
aws lambda update-function-code --region "$(jq -r .awsRegion "${TARGET_FILE}")" \
  --function-name "${FUNCTION}" --zip-file "fileb://${ZIP_DIR}/push-sender.zip" --no-cli-pager >/dev/null
aws lambda wait function-updated-v2 --region "$(jq -r .awsRegion "${TARGET_FILE}")" \
  --function-name "${FUNCTION}"
