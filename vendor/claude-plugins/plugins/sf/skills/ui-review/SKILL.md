---
name: ui-review
description: This skill should be used after UI or cosmetic changes are made, when the user asks to "review the UI", "check the UI changes", "visual review", "does this match the design system", "does this match the Figma", or "this looks off", when reviewing a UI PR or diff, or when the sf:review skill finds that a change affects UI. Also runs as /sf:ui-review. Reviews changed UI against the project's design-system-guidelines.md and the requested outcomes, using browser or screenshot tools when feasible, and reports what could not be visually verified. Not for pre-edit guidance, which sf:design-principles provides.
argument-hint: "[scope: files, component, or page]"
---

# Review changed UI

Check the changed UI against the project's design guidelines and the outcome
the change was meant to deliver. Findings only: it edits no project files,
and screenshots go to the session's scratchpad or temp directory.

## 1. Scope

Use `$ARGUMENTS` when given. Otherwise take the UI files from the change
under review: components, templates, stylesheets, tokens, and the pages that
render them. Identify the pages or states a user would open to see the change.

## 2. Guidelines

If the project's `design-system-guidelines.md` is not already in context,
locate and read it by following step 1 of `../design-principles/SKILL.md`
(project instructions first, then search the consuming repository, prefer the
document closest to the code being edited, never the plugin directory). If it
is missing, review against the patterns in the existing
components and say that no guidelines document was found. Read the document
in full on every run; it is short and it changes. If a Figma frame or mockup
was the source for the change, read it too: the design source wins over the
written rules, and drift between them is a finding, not a judgment call.

## 3. Static review

Read the diff and the components it touches. Check what the change actually
affects, in proportion to its size:

- **Outcome**: the UI does what the request asked, in every state it covers.
- **Layout and consistency**: spacing, typography, color, and component
  usage match the guidelines and neighboring UI; existing components and
  tokens are reused rather than reimplemented.
- **Responsiveness**: breakpoints the project supports still work; nothing
  overflows, overlaps, or clips at small and large widths.
- **Accessibility**: semantic elements, labels and names for controls,
  keyboard reachability, focus visibility, contrast, reduced-motion where
  animation was added.
- **Interaction states**: hover, focus, active, disabled, loading, empty,
  and error states that the change introduces or alters.

## 4. Visual verification

When a running UI can be reached cheaply (a dev server the project
instructions describe, a preview deployment, or Storybook), open the affected
pages with the session's browser or screenshot tools and look at the change
at the widths the guidelines name under a "verify at" or similar section. If
the guidelines name none, use a phone width (375px) and a desktop width
(1280px). Check overlays such as sheets and modals in each state they take
(docked and floating, open and closed). Capture screenshots of the affected
areas and include them in the report rather than asking the user to check;
when a before state is reachable (base branch or deployed preview), capture
matching before and after shots, which also show `sf:pr-visuals` the states
and viewports a PR description needs. When the change moves, holds, reacts
to input, or spans steps, say so, since a still cannot show it and
`sf:pr-visuals` records it.

Do not start heavyweight infrastructure or install tooling to get a preview.
If nothing can be rendered, say so.

## 5. Report

If the guidelines end with a review checklist, run through it and say which
items could not be verified.

Lead with a one-line verdict, then findings with severity, file and line,
what is wrong, and the concrete user-facing impact. Report each finding as a
rule violation, quoting the guideline it breaks when one applies. Use the same
severities as `sf:review` (`major`, `minor`, `suggestion`) so the findings
fold into its report, and rank by user impact: a wrong feedback surface or an
unreachable control outranks a spacing value. Do not restate rules the change
already follows. List explicitly what was visually verified (page, viewport,
state) and what was not. Keep the report proportional: a one-token color
change gets a one-line review.

Do not report hypothetical issues that the static review and screenshots do
not support. If a guideline is wrong or silent for the case reviewed, say so
and suggest the one-line edit to the guidelines file instead of inventing a
rule.
