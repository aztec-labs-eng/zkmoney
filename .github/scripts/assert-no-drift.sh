#!/usr/bin/env bash
# Fail when regenerating an artifact changed anything the repo has committed, naming
# the command that reproduces it locally.
#
# Usage: assert-no-drift.sh <fix-command> <path>...

set -euo pipefail

FIX="${1:?fix-command argument required}"
shift
[ "$#" -gt 0 ] || { echo "::error::at least one path required"; exit 1; }

if git diff --exit-code -- "$@"; then
  exit 0
fi

echo "::error::stale relative to source — regenerate and commit"
printf '\nRun locally:\n  %s\n\nThen commit:\n' "${FIX}"
printf '  %s\n' "$@"
exit 1
