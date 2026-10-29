#!/usr/bin/env bash
# Stands in for aztec, aztec-nargo and nargo on a CI PATH (install-noir-compile-guard.sh). Every Noir
# package the wallet builds is pinned (docs/conventions/pinned-contracts.md), so a CI compile means a
# package lost its pin or a step bypasses it, and the guard fails it. Other subcommands run the real
# tool. NOIR_COMPILE_GUARD=off lets one step compile.
set -euo pipefail

tool=$(basename "$0")
self_dir=$(cd "$(dirname "$0")" && pwd -P)

real=""
IFS=: read -ra path_dirs <<<"$PATH"
for dir in "${path_dirs[@]}"; do
  [[ -n "$dir" && "$(cd "$dir" 2>/dev/null && pwd -P)" != "$self_dir" ]] || continue
  if [[ -x "$dir/$tool" ]]; then
    real="$dir/$tool"
    break
  fi
done
[[ -n "$real" ]] || { echo "$tool: command not found" >&2; exit 127; }

# Fails closed for nargo: only subcommands that never compile run. Aliases such as `e` (execute)
# and options before the subcommand are therefore refused too.
compiles() {
  local arg
  if [[ "$tool" == aztec ]]; then
    [[ "${1:-}" == compile || "${1:-}" == test ]]
    return
  fi
  for arg in "$@"; do
    [[ "$arg" == -* ]] && continue
    case "$arg" in check | fmt | help | lsp | new | init | generate-completion-script) return 1 ;; esac
    return 0
  done
  return 1
}

if [[ "${NOIR_COMPILE_GUARD:-on}" != off ]] && compiles "$@"; then
  echo "::error title=Noir compile in CI::\`$tool $*\` (in $PWD) compiles a Noir package. CI compiles none: pin the package (docs/conventions/pinned-contracts.md)." >&2
  exit 1
fi
exec "$real" "$@"
