#!/usr/bin/env bash
# Gate phase of the parallel all-layer deploy (deploy-new-version.yml): refuse unsupported input
# combinations, prove the publish env, and validate the tier's secret surface — the same refusals
# `deployctl all deploy` makes before its first mutation, minus the artifact assertions the job
# graph itself guarantees.
#
# Usage: DEPLOY_INFRA=<bool> DEPLOY_CONTRACTS=<bool> DEPLOY_BACKEND=<bool> DEPLOY_WEB=<bool>
#        deploy-gates.sh <target>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
: "${DEPLOY_INFRA:=true}" "${DEPLOY_CONTRACTS:=true}" "${DEPLOY_BACKEND:=true}" "${DEPLOY_WEB:=true}"

if [ "${DEPLOY_INFRA}${DEPLOY_CONTRACTS}${DEPLOY_BACKEND}${DEPLOY_WEB}" = "falsefalsefalsefalse" ]; then
  echo "::error::no layer selected — nothing to deploy" >&2
  exit 1
fi

# Without a slice layer there is no store write to preflight — finalize skips the promote.
layers=()
[ "${DEPLOY_INFRA}" != true ] || layers+=(infra)
[ "${DEPLOY_CONTRACTS}" != true ] || layers+=(contracts)
[ "${#layers[@]}" -eq 0 ] || "${HERE}/publish-manifest.sh" preflight "${TARGET}" "${layers[@]}"

source "${HERE}/target-env.sh" "${TARGET}"
if [ -n "${TARGET_INSTALLATION}" ] && [ "${DEPLOY_WEB}" = true ] && [ "${DEPLOY_INFRA}${DEPLOY_CONTRACTS}" != falsefalse ]; then
  [ "${DEPLOY_INFRA}${DEPLOY_CONTRACTS}${DEPLOY_BACKEND}" = truetruetrue ] || {
    echo "A composed installation release requires infra, contracts, and the complete backend" >&2; exit 1;
  }
fi
TIER="${TARGET_ENVIRONMENT}" TARGET_SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")" iac/scripts/validate-secrets.sh

# The deploy binds oxide's manifest accountFactory immutably into ClaimFPC; refuse before the
# terraform apply that follows this gate when the selected manifest carries none (mainnet ships a
# zero placeholder until oxide's ERC-4337 stack lands there). Same gate as deployctl's preflight.
# Keyed on the target's network, not env presence: an unseeded OXIDE_MANIFEST_URL must fail the
# gate loudly (the script's own :? expansion does), never skip it.
if [ "${DEPLOY_CONTRACTS}" = true ] && [ "$(jq -r .network "${TARGET_FILE}")" != sandbox ]; then
  "${HERE}/check-manifest-factory.sh"
  "${HERE}/contracts-binding.sh" check "${TARGET}"
fi
