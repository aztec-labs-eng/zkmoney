#!/usr/bin/env bash
# Resolve which terraform roots to apply, as deploy-infra.yml's job matrix. Review-time
# check/plan is ci-infra.yml — one fixed job per root off ci.yml's flags, nothing here.
#
# Usage: gh api …/commits/SHA --jq '.files[].filename' | iac-roots.sh push
#        iac-roots.sh workflow_dispatch [roots-csv]

set -euo pipefail

# root                  tier    applyOnPush applyEnv   pinToMainHead discover
ROOTS="
iac/envs/staging/core   staging 1 staging    0 0
iac/envs/staging/app    staging 1 staging    0 0
iac/envs/prod/core      core    1 infra-core 0 1
iac/envs/prod/app       prod    0 production 1 0
"

EVENT="${1:?event required}"
ARG="${2:-}"

expand() {
  while read -r root tier push env pin disc; do
    [ -n "${root}" ] || continue
    if [ "${disc}" = 1 ]; then
      # `-printf` is GNU-only; sed keeps this runnable on a mac too.
      find "${root}" -mindepth 1 -maxdepth 2 -name '*.tf' | sed 's|/[^/]*$||' | sort -u |
        while read -r d; do echo "${d} ${tier} ${push} ${env} ${pin}"; done
    else
      echo "${root} ${tier} ${push} ${env} ${pin}"
    fi
  done <<< "${ROOTS}"
}

to_json() {
  jq -R -s -c '[splits("\n")|select(length>0)|split(" +";"")
               |{root:.[0],tier:.[1],applyEnv:.[3],pinToMainHead:(.[4]=="1"),
                 label:(.[0]|split("/")|.[2:]|map((.[0:1]|ascii_upcase)+.[1:])|join(" "))}]'
}

emit() {
  echo "apply=$(to_json <<< "$1")" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "apply: $(awk '{printf "%s%s", (NR>1?", ":""), $1}' <<< "$1")" >&2
}

ROWS="$(expand)"

# Matches a named root and any subroot `discover` found beneath it.
if [ -n "${ARG}" ]; then
  for r in ${ARG//,/ }; do
    grep -qE "^${r}( |/)" <<< "${ROWS}" ||
      {
        echo "Unknown root: ${r}. Known: $(awk '{print $1}' <<< "${ROWS}" | paste -sd, -)" >&2
        exit 1
      }
  done
  ROWS="$(grep -E "^($(tr ',' '|' <<< "${ARG}"))( |/)" <<< "${ROWS}")"
fi

if [ "${EVENT}" = workflow_dispatch ]; then
  emit "${ROWS}"
  exit 0
fi

FILES="$(grep -vE '\.mdx?$' || true)"
COUNT="$(grep -c . <<< "${FILES}" || true)"

# At getCommit's 300-file cap we cannot see the whole push, so fail open and let every
# appliable root re-plan; a no-op plan applies nothing.
if [ "${COUNT}" -ge 300 ]; then
  emit "$(awk '$3==1' <<< "${ROWS}")"
  exit 0
fi

relevant() {
  while read -r root rest; do
    [ -n "${root}" ] || continue
    grep -qE "^(${root}/|iac/modules/)" <<< "${FILES}" && echo "${root} ${rest}"
  done <<< "${ROWS}"
  return 0
}
emit "$(relevant | awk '$3==1')"
