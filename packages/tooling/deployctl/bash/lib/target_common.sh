#!/usr/bin/env bash
# Resolves deploy targets. load_target_env sets TARGET_FILE and TARGET and exports the target's
# settings; load_playground_env exports a playground deployment's settings.
#
# Usage: source bash/lib/target_common.sh

DEPLOYCTL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

read_pinned_app_manifest() (
  local file status digest
  file="$(mktemp)" || return 1
  trap 'rm -f "${file}"' EXIT
  status="$(curl -fsS --no-location --max-time 30 --output "${file}" --write-out '%{http_code}' "$1")" || return 1
  case "${status}:$1" in
    2[0-9][0-9]:https://*|000:file://*) ;;
    *) echo "playground app manifest returned HTTP ${status}" >&2; return 1 ;;
  esac
  digest="$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "${file}")" || return 1
  [ "${digest}" = "${PLAYGROUND_APP_MANIFEST_SHA256:?app manifest pin unset}" ] ||
    { echo "playground app manifest bytes differ from the publication pin" >&2; return 1; }
  cat "${file}"
)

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
    if jq -e '.appManifest != null' "${TARGET_FILE}" >/dev/null; then
      export OXIDE_MANIFEST_URL="$(jq -er '.oxide.manifestUrl' "${TARGET_FILE}")"
      export PLAYGROUND_APP_MANIFEST_SHA256="$(jq -er '.appManifest.sha256' "${TARGET_FILE}")"
      export PLAYGROUND_APP_ACCOUNT_FACTORY="$(jq -er '.appManifest.accountFactory' "${TARGET_FILE}")"
    fi
  fi
}

load_playground_env() { # playground/<deployment>
  local env_file assignment
  env_file="$(mktemp)"
  node "${DEPLOYCTL}/src/playground/export_env.ts" "$1" "${env_file}" || { rm -f "${env_file}"; return 1; }
  while IFS= read -r assignment; do export "${assignment?}"; done < "${env_file}"
  rm -f "${env_file}"
}
