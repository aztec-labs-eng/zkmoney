#!/usr/bin/env bash
# Resolves deploy targets. load_target_env sets TARGET_FILE and TARGET and exports the target's
# settings; load_playground_env exports a playground deployment's settings.
#
# Usage: source bash/lib/target_common.sh

DEPLOYCTL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

load_target_env() { # <target>
  local root key
  root="$(cd "${DEPLOYCTL}/../../.." && pwd)"
  [[ "$1" =~ ^(dev|staging|prod|playground/[a-z]([a-z0-9-]{0,6}[a-z0-9])?)$ ]] || {
    echo "Invalid deployment target: $1" >&2; exit 1;
  }
  key="${1//\//-}"
  key="${key/#playground-/plyg-}"
  # DEPLOY_TARGETS_DIR keeps a test's resolved targets in its own directory, away from the checkout's.
  TARGET_FILE="${DEPLOY_TARGETS_DIR:-${root}/.deploy-state/targets}/${key}.json"
  node "${DEPLOYCTL}/src/target/write_resolved_target.ts" "$1" "${TARGET_FILE}" || return 1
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
}

load_playground_env() { # playground/<deployment>
  local env_file assignment
  env_file="$(mktemp)"
  node "${DEPLOYCTL}/src/playground/export_env.ts" "$1" "${env_file}" || { rm -f "${env_file}"; return 1; }
  while IFS= read -r assignment; do export "${assignment?}"; done < "${env_file}"
  rm -f "${env_file}"
}
