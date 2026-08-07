#!/usr/bin/env bash
# Resolve which terraform roots an event checks, plans and applies, as the job matrices in
# ci-infra.yml (check, plan) and deploy-infra.yml (apply). Changed files on stdin.
#
# Usage: git diff --name-only origin/next... | iac-roots.sh pull_request
#        iac-roots.sh pull_request iac/envs/staging/app,…   (roots already resolved)
#        iac-roots.sh workflow_dispatch [roots-csv]

set -euo pipefail

# root                  tier    planOnPr applyOnPush applyEnv   pinToMainHead discover
# planOnPr is staging-only: prod's plan role trusts environment:infra-core.
ROOTS="
iac/envs/staging/core   staging 1 1 staging    0 0
iac/envs/staging/app    staging 1 1 staging    0 0
iac/envs/prod/core      core    0 1 infra-core 0 1
iac/envs/prod/app       prod    0 0 production 1 0
"

EVENT="${1:?event required}"
ARG="${2:-}"

expand() {
  while read -r root tier plan push env pin disc; do
    [ -n "${root}" ] || continue
    if [ "${disc}" = 1 ]; then
      # `-printf` is GNU-only; sed keeps this runnable on a mac too.
      find "${root}" -mindepth 1 -maxdepth 2 -name '*.tf' | sed 's|/[^/]*$||' | sort -u |
        while read -r d; do echo "${d} ${tier} ${plan} ${push} ${env} ${pin}"; done
    else
      echo "${root} ${tier} ${plan} ${push} ${env} ${pin}"
    fi
  done <<< "${ROOTS}"
}

to_json() {
  jq -R -s -c '[splits("\n")|select(length>0)|split(" +";"")
               |{root:.[0],tier:.[1],applyEnv:.[4],pinToMainHead:(.[5]=="1"),
                 label:(.[0]|split("/")|.[2:]|map((.[0:1]|ascii_upcase)+.[1:])|join(" "))}]'
}

emit() {
  local name="$1" rows="$2"
  echo "${name}=$(to_json <<< "${rows}")" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "${name}: $(awk '{printf "%s%s", (NR>1?", ":""), $1}' <<< "${rows}")" >&2
}

ROWS="$(expand)"
ALL_ROOTS="$(awk '{print $1}' <<< "${ROWS}" | paste -sd, -)"

# Matches a named root and any subroot `discover` found beneath it, so a caller that only
# knows the four table paths still reaches iac/envs/prod/core/<sub>.
if [ -n "${ARG}" ]; then
  for r in ${ARG//,/ }; do
    grep -qE "^${r}( |/)" <<< "${ROWS}" || { echo "Unknown root: ${r}. Known: ${ALL_ROOTS}" >&2; exit 1; }
  done
  ROWS="$(grep -E "^($(tr ',' '|' <<< "${ARG}"))( |/)" <<< "${ROWS}")"
fi

if [ "${EVENT}" = workflow_dispatch ]; then
  emit check ""; emit plan ""; emit apply "${ROWS}"
  exit 0
fi

# ci-infra.yml passes roots ci.yml's detect already resolved, so there is no diff to read.
if [ "${EVENT}" = pull_request ] && [ -n "${ARG}" ]; then
  emit check "${ROWS}"
  emit plan "$(awk '$3==1' <<< "${ROWS}")"
  emit apply ""
  exit 0
fi

FILES="$(grep -vE '\.mdx?$' || true)"
COUNT="$(grep -c . <<< "${FILES}" || true)"

# Draft emits rather than skipping the job: a skipped `detect` outputs "" not "[]", and
# fromJSON chokes on that. After the read above, or an unread pipe SIGPIPEs the writer.
if [ "${DRAFT:-}" = true ]; then
  emit check ""; emit plan ""; emit apply ""
  exit 0
fi

# At the API's cap we cannot see the whole change, so fail open; a no-op plan applies
# nothing. listFiles stops at 3000, getCommit at 300.
if [ "${EVENT}" = push ]; then CAP=300; else CAP=3000; fi
relevant() {
  [ "${COUNT}" -ge "${CAP}" ] && { echo "${ROWS}"; return; }
  while read -r root rest; do
    [ -n "${root}" ] || continue
    grep -qE "^(${root}/|iac/modules/)" <<< "${FILES}" && echo "${root} ${rest}"
  done <<< "${ROWS}"
  return 0
}

if [ "${EVENT}" = push ]; then
  emit check ""; emit plan ""
  emit apply "$(relevant | awk '$4==1')"
  exit 0
fi

REL="$(relevant)"
emit check "${REL}"
emit plan "$(awk '$3==1' <<< "${REL}")"
emit apply ""
