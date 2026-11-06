#!/usr/bin/env bash
# Resolves a deploy target into TARGET_FILE and exports its TARGET_* settings.
#
# Usage: source load_target_env.sh <target>

_target_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
_target_selection="${1:?target required}"
[[ "${_target_selection}" =~ ^(dev|staging|prod|playground/[a-z]([a-z0-9-]{0,6}[a-z0-9])?)$ ]] || {
  echo "Invalid deployment target: ${_target_selection}" >&2; exit 1;
}
_target_key="${_target_selection//\//-}"
_target_key="${_target_key/#playground-/plyg-}"
# DEPLOY_TARGETS_DIR keeps a test's resolved targets in its own directory, away from the checkout's.
TARGET_FILE="${DEPLOY_TARGETS_DIR:-${_target_root}/.deploy-state/targets}/${_target_key}.json"
node "${_target_root}/packages/tooling/deployctl/src/cli.ts" resolve "${_target_selection}" "${TARGET_FILE}" || return 1
TARGET="$(jq -r .target "${TARGET_FILE}")"
TARGET_ENVIRONMENT="$(jq -r .environment "${TARGET_FILE}")"
TARGET_DEPLOYMENT="$(jq -r '.deployment // ""' "${TARGET_FILE}")"
TARGET_PROFILE_PREFIX="$(jq -r .profilePrefix "${TARGET_FILE}")"
TARGET_RESOURCE_PREFIX="$(jq -r .resourcePrefix "${TARGET_FILE}")"
TARGET_SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION TARGET_ENVIRONMENT TARGET_DEPLOYMENT TARGET_PROFILE_PREFIX TARGET_RESOURCE_PREFIX TARGET_SSM_PREFIX
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  export NODE_URL="$(jq -r '.nodeUrl // empty' "${TARGET_FILE}")"
  export V5_ARCHIVE_NODE_URL="$(jq -r '.v5ArchiveNodeUrl // empty' "${TARGET_FILE}")"
  export MANIFEST_AZTEC_VERSION="$(jq -r .generation "${TARGET_FILE}")"
  export OXIDE_PORTAL="$(jq -r '.oxide.portal // empty' "${TARGET_FILE}")"
fi
unset _target_root _target_selection _target_key
