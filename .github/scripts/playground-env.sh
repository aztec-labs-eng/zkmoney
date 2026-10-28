#!/usr/bin/env bash
_plyg_env_file="$(mktemp)"
if ! node "$(dirname "${BASH_SOURCE[0]}")/../../packages/tooling/deployctl/src/playground.ts" env \
  "${1:?target required}" "${_plyg_env_file}"; then
  rm -f "${_plyg_env_file}"
  return 1
fi
while IFS= read -r _plyg_assignment; do
  export "${_plyg_assignment?}"
done < "${_plyg_env_file}"
rm -f "${_plyg_env_file}"
unset _plyg_env_file _plyg_assignment
