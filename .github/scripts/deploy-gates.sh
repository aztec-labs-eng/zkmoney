#!/usr/bin/env bash
# Gate phase of the parallel all-layer deploy (deploy-new-version.yml): refuse unsupported input
# combinations, prove the publish env, sync the oxide pins, and validate the tier's secret
# surface — the same refusals `deployctl all deploy` makes before its first mutation, minus the
# artifact assertions the job graph itself guarantees.
#
# Usage: SKIP_INFRA=<bool> SKIP_CONTRACTS=<bool> DEPLOY_WEB=<bool> deploy-gates.sh <target>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
: "${SKIP_INFRA:=false}" "${SKIP_CONTRACTS:=false}" "${DEPLOY_WEB:=false}"

if [ "${SKIP_INFRA}" = true ] && [ "${SKIP_CONTRACTS}" = true ]; then
  echo "::error::both publishes skipped — no slice would carry the promoted entry" >&2
  exit 1
fi
if [ "${DEPLOY_WEB}" = true ] && [ "${SKIP_CONTRACTS}" = true ]; then
  echo "::error::the web bundle builds in the contracts job; for a wallet-only publish use deploy-web-wallet.yml" >&2
  exit 1
fi

layers=()
[ "${SKIP_INFRA}" = true ] || layers+=(infra)
[ "${SKIP_CONTRACTS}" = true ] || layers+=(contracts)
"${HERE}/publish-manifest.sh" preflight "${TARGET}" "${layers[@]}"

"${HERE}/sync-oxide-pins.sh" "${TARGET}"
TIER="${TARGET}" iac/scripts/validate-secrets.sh
