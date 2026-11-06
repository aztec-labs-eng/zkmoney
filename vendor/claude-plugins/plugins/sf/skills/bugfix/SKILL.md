---
name: bugfix
description: This skill should be used when sf:triage hands off an accepted bug (its --fix option), or when the user runs /sf:bugfix on a Linear issue that sf:triage has accepted. Also runs as /sf:bugfix. Fixes the bug reproduction-first, turning the triage reproduction into a regression test that fails before the fix and passes after, then validates and reviews the change. Not for general fix or change requests, which sf:implement handles, and not for deciding whether a bug is real, which sf:triage does.
argument-hint: "<issue ID or Linear URL> [--handoff <path>]"
---

# Fix a triaged bug

Fix a bug that `sf:triage` has accepted, starting from its reproduction. The
reproduction must fail before any code changes and pass after them; a fix
without that proof is not done.

## 1. Establish the bug

Parse `$ARGUMENTS` for the issue and an optional `--handoff <path>`.

- **Handoff given** (from `sf:triage --fix`): read the JSON. It holds the
  issue, the assessed commit, the triage comment URL, the reproduction
  (`command`, `expected`, `observed`, artifact paths), and the acceptance
  criteria, plus every reviewer's reproduction.
- **No handoff**: fetch the issue and its comments with the session's
  Linear integration and find the latest comment ending in an
  `sf:triage run <runId>, verdict <VERDICT>` footer. Use it only if the
  verdict is ACCEPT, and use the local `.sf-triage/<ID>/<runId>/handoff.json`
  when it exists, otherwise the comment's reproduction and acceptance
  criteria sections.

If neither gives an accepted bug with a reproduction, stop and suggest
running `/sf:triage <ID>` first. Never fix an unaccepted report from here.

Work in the current checkout. If `HEAD` differs from the assessed commit,
say so; step 3 decides whether the bug is still there. If the working tree
has changes this task did not make, ask before touching them.

## 2. Inspect before editing

Read the repository's own instructions (`CLAUDE.md`, `AGENTS.md`,
`README`, contributing guides), the code the triage evidence points at,
callers of anything you will change, and the project's test commands.

If the fix touches UI (components, templates, styles, tokens, visible copy),
invoke `sf:design-principles` before the first UI edit.

## 3. Regression test first

Turn the reproduction into a test in the project's own suite, following its
conventions, that asserts the expected behaviour. Run it and confirm it
fails at the current `HEAD` for the reported reason. If it passes, or fails
for a different reason, stop and report what you observed instead of
changing code.

Once it fails for the reported reason, invoke `sf:linear-sync` with
`start <ID>` to move the issue to In Progress. It never holds up the fix;
carry what it reports into the summary.

## 4. Fix the root cause

Make the smallest change that removes the cause the evidence identifies,
using the project's existing patterns. Do not refactor unrelated code or
widen scope.

## 5. Validate

Run the regression test (it must pass), the original reproduction command
from the handoff (first bring up the local stack it needs, with `/run` in
Claude Code or the triage runbook's Stack section), and the project's
checks that cover the change: typecheck, lint, and the relevant tests.
Confirm each acceptance criterion. Report each with its real result. Never
claim a check passed that did not run.

## 6. Review and resolve

Invoke `sf:review` on the change; it fixes what is worth fixing and re-runs
the project checks its fixes affect. When it reports that it changed files,
re-run step 5's regression test, reproduction, and acceptance criteria, and
when the regression test itself changed, confirm again that it fails
without the fix.

## 7. Pull request (only when asked) and summary

When the user asks for a PR or a push to one, invoke `sf:pr`. Finish with
a short summary: the cause, the fix, the regression test, validation
results, review findings resolved or left open, and the Linear updates
made or not made. This skill changes the Linear issue only through
`sf:linear-sync`.

## Skill references

In Claude Code, invoke `sf:linear-sync`, `sf:design-principles`,
`sf:review`, and `sf:pr` with the Skill tool. In other agents, read
`../linear-sync/SKILL.md`, `../design-principles/SKILL.md`,
`../review/SKILL.md`, or `../pr/SKILL.md` and follow it.
