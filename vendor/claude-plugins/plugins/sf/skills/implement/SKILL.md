---
name: implement
description: This skill should be used for any request to implement, build, add, fix, change, update, or refactor something in the codebase, whether given as a plain prompt ("fix the mobile nav overlapping the footer"), a Linear issue ID or URL ("WALLET-123"), or both, and for "okay, fix it" or "go ahead and build that" after an investigation. Also runs as /sf:implement. Not for explanation-only questions, investigations, planning, or review requests.
argument-hint: "[prompt | Linear issue ID or URL | both]"
---

# Implement a change

One workflow for every entry point: a plain prompt, a Linear issue, or both. A
ticket is never required, never created implicitly, and a plain request is
never forced into a ticket template.

Scale everything below to the task. A one-line fix needs no plan, no
artifacts, and a two-sentence summary.

## 1. Establish the outcomes

Parse `$ARGUMENTS`. When arguments are empty, derive the request from the
conversation: the user's latest implementation request plus any investigation
or findings that preceded it ("okay, fix it" means fix what was just found).

- **Plain text**: state the observable outcomes the request implies, in one or
  two lines. Reuse constraints already given in the conversation.
- **Linear issue ID or URL** (for example `WALLET-123` or a `linear.app` URL):
  fetch the issue with the session's Linear integration and read its title,
  description, labels, comments, and linked issues as far as they matter. Any
  existing issue may be implemented regardless of the repository's
  `.claude/sf.json` ticket-creation defaults.
- **Both**: the ticket supplies the outcomes; the prompt adds or overrides
  constraints for this run.

If a referenced ticket or link cannot be fetched, say exactly what is missing.
Proceed only when the conversation already establishes the work well enough;
otherwise ask for the missing detail. Never guess at a ticket's content.

Ask a question only when an unresolved ambiguity would materially change the
result. Otherwise make the routine call, state it, and continue.

Once the work for a Linear issue is established, invoke `sf:linear-sync`
with `start <ID>` to move the issue to In Progress. It never holds up the
work; carry what it reports into the summary.

## 2. Inspect before editing

Read the consuming repository's own instructions (`CLAUDE.md`, `AGENTS.md`,
`README`, contributing guides) and the code around the change: callers of
anything being modified, existing components or utilities that already do
part of the job, and the project's test and check commands. Prefer the
existing architecture over new abstractions.

## 3. Detect UI or cosmetic work

Treat the work as UI work when any of these hold: the request mentions layout,
styling, components, responsiveness, copy in the interface, or visual
behavior, however small ("add a button", "fix this error message", "make the
sheet wider", "match the Figma", "tweak the copy", "this looks off"); the user
or an earlier finding in the conversation described the work as UI; the files
being edited are components, templates, stylesheets, or design tokens; or a
ticket carries a UI, design, frontend, or cosmetic label. Labels are a hint,
not a requirement. Backend, SDK, contract, CI, or tooling changes with no
rendered surface are not UI work.

Before the first UI edit, invoke the `sf:design-principles` skill. If UI work
only becomes apparent part way through, invoke it then, before touching the
UI files.

## 4. Implement

Make the smallest coherent change that delivers the outcomes using the
project's existing patterns, components, tokens, and conventions. Do not
refactor unrelated code, reformat, or add scaffolding the task does not need.
Keep implementation choices open where the request leaves them open; follow
any mandatory constraints exactly.

## 5. Validate

Run the checks the project already defines and that cover the change:
typecheck, lint, the relevant tests, build where cheap. Add or update tests
when they meaningfully cover changed behavior; do not add tests for their own
sake. Report what ran and its real result. Never claim a check passed that
did not run.

## 6. Review and resolve

Invoke the `sf:review` skill against the completed change (no arguments, so
it reviews the current task's changes). It fixes what is worth fixing; carry
the findings it leaves open, and why, into the summary.

## 7. Pull request (only when asked)

When the user asks for a PR or a push to one, invoke the `sf:pr` skill.

## 8. Summarize

Finish with a short summary: outcomes delivered, validation performed with
results, review findings resolved or left open, the Linear updates made or
not made, and any blockers or assumptions. Lead with the outcome.

## Follow-ups

A follow-up edit to the same task continues this workflow from the step it
touches. Do not restart from step 1, do not re-read skills already in
context, and do not re-run unaffected checks. At step 6, pass `sf:review`
the paths the follow-up changed as its scope, and tell it which findings the
last review left open and why.

## Skill references

In Claude Code, invoke the named skills with the Skill tool. In other agents,
read the sibling `SKILL.md` under `../linear-sync/`, `../design-principles/`,
`../review/`, or `../pr/` and follow it.
