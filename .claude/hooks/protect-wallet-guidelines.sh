#!/usr/bin/env bash
# PreToolUse(Bash) hook: blocks shell writes to the wallet guidelines. settings.json denies the
# edit tools; this covers sed -i, redirects, mv, rm and git restores.
# ponytail: pattern match on the command line, so an indirect write (a script, a glob) gets
# through. CODEOWNERS review is the real gate.

set -euo pipefail

cmd=$(jq -r '.tool_input.command // empty')
case "$cmd" in
  *wallet-architecture.md*) ;;
  *) exit 0 ;;
esac

if printf '%s' "$cmd" | grep -Eq '>|\btee\b|\b(sed|perl)\b[^|;&]*-i|\b(mv|rm|cp|truncate|dd|patch|ln)\b|\bgit\b[^|;&]*\b(checkout|restore|apply|rm|mv|am|cherry-pick)\b'; then
  echo "docs/conventions/wallet-architecture.md is read-only for agents. Propose the change to a human instead." >&2
  exit 2
fi
