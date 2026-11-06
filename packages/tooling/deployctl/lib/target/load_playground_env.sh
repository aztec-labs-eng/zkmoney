#!/usr/bin/env bash
# Exports a playground deployment's settings (playground.ts env) into the sourcing shell.
#
# Usage: source load_playground_env.sh playground/<deployment>

_plyg_env_file="$(mktemp)"
if ! node "$(dirname "${BASH_SOURCE[0]}")/../../src/playground.ts" env \
  "${1:?target required}" "${_plyg_env_file}"; then
  rm -f "${_plyg_env_file}"
  return 1
fi
while IFS= read -r _plyg_assignment; do
  export "${_plyg_assignment?}"
done < "${_plyg_env_file}"
rm -f "${_plyg_env_file}"
unset _plyg_env_file _plyg_assignment
