#!/usr/bin/env bash
# PostToolUse(Edit|Write|MultiEdit) hook: report the test-lint violations an edit adds to a test
# file (packages/tooling/test-lint) to Claude.

set -euo pipefail

file_path=$(jq -r '.tool_input.file_path // empty')
[ -n "$file_path" ] && [ -f "$file_path" ] || exit 0
package="$CLAUDE_PROJECT_DIR/packages/tooling/test-lint"
# A worktree without an install has no ESLint yet.
[ -d "$package/node_modules/eslint" ] || exit 0

if ! output=$(node "$package/ratchet.mjs" "$file_path" 2>&1); then
  echo "$output" >&2
  exit 2
fi
