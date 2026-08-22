#!/usr/bin/env bash
# Stop hook: if code under tracked source dirs changed but DESIGN.md did not,
# remind Claude to update DESIGN.md (or explicitly state why no update is needed).
#
# Loop guard: respects `stop_hook_active` in the JSON input — if Claude is
# already responding to a Stop-hook prompt, this hook stays silent to avoid
# infinite re-prompts.
set -u

INPUT="$(cat)"
STOP_ACTIVE="$(printf '%s' "$INPUT" | jq -r '.stop_hook_active // false' 2>/dev/null || echo false)"
if [ "$STOP_ACTIVE" = "true" ]; then
  exit 0
fi

REPO="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null)}"
if [ -z "$REPO" ] || [ ! -d "$REPO/.git" ]; then
  exit 0
fi

cd "$REPO" || exit 0

# Files the workflow rule considers "design-relevant". Maps to the components
# DESIGN.md actually documents (§2 protocol, §3 architecture, §4 CI, §5 IaC/release).
# Broad by design: per-package READMEs, tests, and routine package.json bumps will
# also match — when they do, the right response is to explicitly note that no
# DESIGN.md update is needed before stopping, not to update DESIGN.md anyway.
RELEVANT_REGEX='^(packages/(core|contracts|sdk|front-core|proving-progress|l1-bridge|backend|mobile/(wallet-mobile|aztec|noir|obsidion))/|\.github/workflows/|scripts/)'

CHANGED="$(git status --porcelain | awk '{print $2}' | grep -E "$RELEVANT_REGEX" || true)"
if [ -z "$CHANGED" ]; then
  exit 0
fi

# Paths that match the broad RELEVANT_REGEX above but never require a DESIGN.md
# update: tests, per-package READMEs, and generated lockfiles carry no
# protocol/architecture impact. Drop them so the reminder stays silent when only
# doc-irrelevant files changed. (Comment-only / typo edits to real source also
# need no update, but that is a content judgment this path-based filter cannot
# make — those still prompt.)
#
# `deployed-contracts.json` is in the same category despite being tracked: it holds the real
# testnet/mainnet addresses, but its `sandbox` slots are empty in git and get filled in locally by
# `sandbox-up.sh`, so the file is dirty on every machine running a sandbox. Its sibling
# `sandbox.json` is gitignored outright for the same reason. What the deploy PIPELINE does is
# design-relevant and lives in `packages/backend/src/`, which still prompts; the address record it
# emits is not.
DOC_IRRELEVANT_REGEX='(^|/)(__tests__|__mocks__|tests?)/|\.(test|spec)\.[cm]?[jt]sx?$|(^|/)README(\.[^/]+)?\.md$|(^|/)(Podfile\.lock|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|deployed-contracts\.json)$'

CHANGED="$(printf '%s\n' "$CHANGED" | grep -Ev "$DOC_IRRELEVANT_REGEX" || true)"
if [ -z "$CHANGED" ]; then
  exit 0
fi

DESIGN_CHANGED="$(git status --porcelain DESIGN.md 2>/dev/null)"
if [ -n "$DESIGN_CHANGED" ]; then
  exit 0
fi

cat >&2 <<EOF
[design-check] Design-relevant files changed but DESIGN.md was not updated:

$CHANGED

Per CLAUDE.md, update DESIGN.md to reflect the change, OR explicitly state why no doc update is needed (e.g. comment-only, test-only with no protocol impact) before stopping.
EOF
exit 2
