---
title: Sample pre-push hook for pnpm verify
---

# Sample pre-push hook for pnpm verify

This sample is not installed. Whether agents run it is a team decision. To try it, add the block below to your own `.claude/settings.local.json`.

The hook runs before each Claude Code Bash call. When the command contains `git push`, the hook runs `pnpm verify --quick`. A failure exits with code 2, so Claude Code blocks the push and shows the verify summary to the agent. Other commands pass through.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "timeout": 300,
            "command": "jq -r '.tool_input.command // empty' | grep -Eq '(^|[;&|[:space:]])git[[:space:]]+push([[:space:]]|$)' || exit 0; cd \"$CLAUDE_PROJECT_DIR\" && node scripts/verify.mjs --quick >&2 || exit 2"
          }
        ]
      }
    ]
  }
}
```

The hook needs `jq`. It checks only the packages that own a changed file. Run `pnpm verify` for the full CI package plan.
