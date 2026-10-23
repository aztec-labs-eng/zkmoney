#!/usr/bin/env bash
# Source from deployment scripts to resolve a stable installation independently of its generation.
_target_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
_target_selection="${1:?target required}"
_target_key="${_target_selection//\//-}"
[[ "${_target_selection}" =~ ^(dev|staging|prod)(/[a-z0-9-]+)?$ ]] || {
  echo "Invalid deployment target: ${_target_selection}" >&2; exit 1;
}
TARGET_FILE="${_target_root}/.deploy-state/targets/${_target_key}.json"
node "${_target_root}/packages/tooling/deployment-control/src/cli.ts" resolve "${_target_selection}" "${TARGET_FILE}"
TARGET="$(jq -r .target "${TARGET_FILE}")"
TARGET_ENVIRONMENT="$(jq -r .environment "${TARGET_FILE}")"
TARGET_INSTALLATION="$(jq -r '.installation // ""' "${TARGET_FILE}")"
TARGET_PROFILE_PREFIX="$(jq -r .profilePrefix "${TARGET_FILE}")"
TARGET_RESOURCE_PREFIX="$(jq -r .resourcePrefix "${TARGET_FILE}")"
TARGET_SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION
export TARGET_ENVIRONMENT TARGET_INSTALLATION TARGET_PROFILE_PREFIX TARGET_RESOURCE_PREFIX TARGET_SSM_PREFIX
if [ -n "${TARGET_INSTALLATION}" ]; then
  INSTALLATION_REGISTRATION_MODE="$(jq -r .registrationMode "${TARGET_FILE}")"
  export INSTALLATION_REGISTRATION_MODE
  MANIFEST_AZTEC_VERSION="$(jq -r .generation "${TARGET_FILE}")"
  OXIDE_MANIFEST_URL="$(jq -r .oxide.manifestUrl "${TARGET_FILE}")"
  OXIDE_PORTAL="$(jq -r .oxide.portal "${TARGET_FILE}")"
  PAYLINK_DOMAIN="$(jq -r .paylinkDomain "${TARGET_FILE}")"
  NODE_URL="$(jq -r .nodeUrl "${TARGET_FILE}")"
  OXIDE_EXPECTED_GIT_SHA="$(jq -r .oxide.expectedGitSha "${TARGET_FILE}")"
  DEPLOY_ROLLUP_VERSION="$(jq -r .shared.rollupVersion "${TARGET_FILE}")"
  OXIDE_EXPECTED_NAME_REGISTRY="$(jq -r .nameRegistry "${TARGET_FILE}")"
  DEPLOY_L1_CHAIN_ID="$(jq -r .shared.l1ChainId "${TARGET_FILE}")"
  export MANIFEST_AZTEC_VERSION OXIDE_MANIFEST_URL OXIDE_PORTAL PAYLINK_DOMAIN NODE_URL OXIDE_EXPECTED_GIT_SHA DEPLOY_ROLLUP_VERSION OXIDE_EXPECTED_NAME_REGISTRY DEPLOY_L1_CHAIN_ID
fi
unset _target_root _target_selection _target_key
