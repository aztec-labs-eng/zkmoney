#!/usr/bin/env bash
# PreToolUse(Write) hook: when a NEW Markdown file is created under any docs/
# directory, inject the docs authoring conventions into Claude's context.
#
# Add new conventions as additional lines in the INSTRUCTIONS array below.

set -euo pipefail

INSTRUCTIONS=(
  "Begin every file with YAML front matter (delimited by ---) that includes at least a 'title' field."
  "Keep each paragraph on one line. The repo does not hard-wrap Markdown."
  "When linking to another .md file, deep-link to the relevant section anchor rather than the file alone, e.g. [Cancel (README)](./README.md#cancel-and-retry), unless the whole file is the target."
  # Add more docs conventions here, one per line.
)

file_path=$(jq -r '.tool_input.file_path // empty')

# Only act on new (not-yet-existing) .md files inside a docs/ directory.
case "$file_path" in
  */docs/*.md) ;;
  *) exit 0 ;;
esac
[ -f "$file_path" ] && exit 0

# Build a Markdown bullet list of the conventions.
context="Docs authoring conventions for this new Markdown file:"
for line in "${INSTRUCTIONS[@]}"; do
  context+=$'\n'"- ${line}"
done

jq -n --arg ctx "$context" \
  '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $ctx}}'
