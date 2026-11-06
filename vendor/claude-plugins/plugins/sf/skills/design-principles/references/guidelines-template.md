# design-system-guidelines.md: what to put in it

This is the shape of the document `sf:design-principles` reads before UI
edits and `sf:ui-review` checks against afterward. Keep it short, keep it in
the consuming repository (at the root, or at a path named in the project's
`CLAUDE.md` or `AGENTS.md`), and let it grow from real changes. Project
specifics such as package paths, component names, token files, viewport
widths, and copy rules belong here, not in the plugin.

Write rules as requirements ("must", "never") or recommendations ("should",
"prefer") so the skills can tell them apart.

```markdown
# Design system guidelines

## Where things live
- Design system package: `<path>` (exports in `<path>/src/index.ts`, one doc per component in `<path>/docs/`)
- App shared UI: `<path>` (list the chrome components that must be reused, e.g. modal, warning, page frame)
- Tokens: `<path to styles file>`; type classes `<prefix>-type-*`
- Design source: Figma file `<name>`; Figma wins over this document, raise drift rather than picking silently

## Tokens
- Colors, spacing, radii, and type MUST come from the token file. No new hex values or raw sizes.

## Surfaces
- Sheets and modals: system width `<rule>`, docked full width on phones; content scrolls inside.
- One primary (gradient) CTA per screen or sheet; its label names the outcome.
- Error and confirm surfaces carry one message and at most two actions.

## Feedback
- Inline field errors go under the field, in the error color, with an icon.
- Blocking failures go through `<reportable error helper>`.
- Transient outcomes use a toast.

## Forms
- <field layout, validation timing, disabled and loading rules>

## Copy
- <locale spelling>, sentence case, preferred vocabulary (e.g. "funds" not "money"), no exclamation marks.

## Accessibility and motion
- Icon-only controls MUST have an accessible label.
- New motion MUST respect `prefers-reduced-motion`.

## Verify at
- Phone: 375px and 640px. Desktop: 1280px. Sheets both docked and floating where relevant.

## Review checklist
- [ ] Tokens only, no raw values
- [ ] Existing component reused or extended, not forked
- [ ] Right feedback surface for each outcome
- [ ] One primary CTA; action counts within limits
- [ ] Copy rules followed
- [ ] Labels on icon-only controls; reduced motion respected
- [ ] Checked at the listed widths and states

## Changing this document
- If a rule is wrong or missing for a real change, edit this file in the same PR.
```

Replace every `<placeholder>` with the project's values and delete sections
that do not apply. The review checklist at the end is what `sf:ui-review`
runs through; keep it to the items that catch real mistakes.
