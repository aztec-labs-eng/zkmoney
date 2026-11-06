#!/bin/sh
# sf SessionStart hook: inject the short routing policy as additional context.
# Runs on startup, resume, clear, and compact. No network, no state, no
# transcript access. Fails open: any problem exits 0 with no output.
set -u

# Drain stdin (the hook input JSON is not needed).
cat >/dev/null 2>&1 || true

policy='sf plugin routing policy:
- New requests to implement, build, add, fix, change, or refactor code use the sf:implement skill, whether given as a plain prompt, a Linear issue ID or URL, or both. No ticket is required and none is created implicitly.
- "Okay, fix it" or similar after an investigation is an implementation request: carry the findings into sf:implement.
- Follow-up edits to work already in progress continue the active sf:implement workflow. Do not restart it and do not re-read a skill whose instructions are already in context.
- Questions, investigations, explanations, and planning keep their requested scope and do not start implementation. In plan mode, plan only.
- Requests to review code, a diff, a branch, or a PR use sf:review, which fixes the findings worth fixing; pass --report-only when the user asks only for findings. It commits and opens a PR only with --create-pr.
- Requests to open or update a PR, and every push to a PR'\''s branch, use sf:pr.
- Create a Linear ticket only when the user asks, via sf:create-ticket. Never prompt for its configuration outside that skill.
- sf:implement, sf:bugfix, and sf:pr change the Linear issue'\''s status, PR link, and assignee only through sf:linear-sync. A Linear edit the user asks for directly is made as asked.
- UI or cosmetic work uses sf:design-principles before editing UI and sf:ui-review when reviewing UI changes, with or without a ticket.
- A PR with must-fix items before merging keeps them as merge requirements in its description with sf:merge-requirements, synced on every push to the PR.
- Bug triage runs only when the user invokes /sf:triage; never triage a Linear bug ad hoc or from another workflow. sf:bugfix runs from sf:triage --fix or when the user names it; other fix requests stay with sf:implement.
- After a resume or compaction, if a skill'\''s instructions are needed but no longer in context, load that skill again and continue from the current step; do not restart completed work.'

# Escape for JSON: backslashes, double quotes, newlines.
escaped=$(printf '%s' "$policy" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | awk 'NR>1{printf "\\n"} {printf "%s", $0}')

printf '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"%s"}}\n' "$escaped"
exit 0
