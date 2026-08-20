#!/usr/bin/env bash
# Write a target's `derived` SSM parameters (iac/secrets/manifest.json class=derived) from the
# oxide env manifest — the ONE deploy-time SSM writer. These are public contract addresses, not
# secrets; they move when the tier's oxide stack moves, so a change is written but shouted
# (PIN MOVED) in the deploy log. Field precedence mirrors extractOxideEnvTuple
# (packages/core/src/oxide/index.ts) — v3 renamed registry -> accountRegistry, and per-version
# values live under versions.<stack>.current with deployment-wide ones in top-level `shared`.
#
# Usage: OXIDE_MANIFEST_URL=… OXIDE_STACK=… sync-oxide-pins.sh <target>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
MANIFEST="iac/secrets/manifest.json"
TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

: "${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL required}"
: "${OXIDE_STACK:?OXIDE_STACK required}"

oxide_manifest="$(curl -fsS --max-time 15 "${OXIDE_MANIFEST_URL}")" ||
  { echo "cannot fetch oxide manifest ${OXIDE_MANIFEST_URL}" >&2; exit 1; }

derive() {
  local field="$1"
  echo "${oxide_manifest}" | jq -r --arg v "${OXIDE_STACK}" --arg f "${field}" '
    if $f == "accountRegistry" then
      .shared.accountRegistry // .versions[$v].current.accountRegistry
        // .shared.registry // .versions[$v].current.registry // empty
    else
      .shared[$f] // .versions[$v].current[$f] // empty
    end'
}

created=0 moved=0 unchanged=0 skipped=0

while IFS=$'\x1f' read -r path source; do
  value="$(derive "${source#oxide:}")"
  [[ "${value}" =~ ^0x[0-9a-fA-F]{40}$ ]] ||
    { echo "derived ${path} is not an L1 address (stack ${OXIDE_STACK}): '${value}'" >&2; exit 1; }

  # Zero is oxide's "not ours to publish" (prod.json's accountFactory is self-deployed — runbook
  # Part 2). Never write it: the operator-seeded value stays.
  if [[ "${value}" =~ ^0x0{40}$ ]]; then
    echo "SKIP ${path}: oxide manifest publishes the zero address — leaving the seeded value"
    skipped=$((skipped + 1)); continue
  fi

  param="${SSM_PREFIX}/${path}"
  current="$(aws ssm get-parameter --name "${param}" --with-decryption \
    --query Parameter.Value --output text 2>/dev/null || true)"
  if [ "${current}" = "${value}" ]; then
    unchanged=$((unchanged + 1)); continue
  fi

  aws ssm put-parameter --name "${param}" --type SecureString \
    --value "${value}" --overwrite >/dev/null
  if [ -z "${current}" ] || [ "${current}" = REPLACE ]; then
    echo "created ${param} = ${value}"; created=$((created + 1))
  else
    echo "PIN MOVED ${param}: ${current} -> ${value} (stack ${OXIDE_STACK})"; moved=$((moved + 1))
  fi
done < <(jq -r --arg env "${TARGET}" '
  .entries[] | select(.class == "derived" and (.tiers | index($env))) |
  [.path, .source] | join("\u001f")' "${MANIFEST}")

echo "oxide pins ${TARGET}: ${created} created, ${moved} moved, ${unchanged} unchanged, ${skipped} skipped"
