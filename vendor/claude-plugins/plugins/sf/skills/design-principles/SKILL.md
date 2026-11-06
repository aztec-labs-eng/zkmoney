---
name: design-principles
description: This skill should be used before editing UI code (components, templates, stylesheets, design tokens, layouts, visible copy) and when the user asks to "follow the design system" or "apply our design guidelines", including small requests such as "add a button", "fix this error message", "make the sheet wider", "match the Figma", "tweak the copy", or "this looks off". Also runs as /sf:design-principles. Loads the consuming project's design-system-guidelines.md and applies it while editing; it does not create a design system or block work when the document is missing. Not for checking finished UI, which sf:ui-review does, and not for backend, SDK, CI, or tooling changes with no rendered surface.
---

# Apply the project's design principles

Load the consuming repository's design guidance before changing its UI, and
apply it while editing. A change that follows the guidelines gets reviewed on
its substance; one that drifts gets sent back.

## 1. Locate and read the guidelines

Resolve everything from the consuming repository (the repository being worked
in), never from the plugin's own directory.

1. If the project's instructions (`CLAUDE.md`, `AGENTS.md`, `README`,
   contributing docs) name a path for the design guidelines, use that.
2. Otherwise search the repository for `design-system-guidelines.md`,
   ignoring `node_modules`, build output, and vendored code. If several
   exist, prefer the one closest to the package or app being edited.
3. If the document is missing, say so in one line and proceed using the
   established patterns found in the existing components and styles. Do not
   create a guidelines document, and do not stop routine work over it.
   `references/guidelines-template.md` shows what such a document usually
   contains, for when the team wants to add one.

Read the document in full every time this skill runs, even when it was read
in an earlier task. It is short and it changes; never work from memory of it.
Note which sections the task touches. Distinguish:

- **Requirements** (must, never, always, required): follow them exactly.
- **Recommendations** (should, prefer, consider): follow them unless the
  task or existing code gives a concrete reason not to, and say why when
  departing from one.

## 2. Read the design source

If a Figma frame, mockup, or screenshot is named or linked, read it with the
design tools available in the session and name the frame or node in the work.
The design source wins over the written guidelines. When they disagree, say
so and ask which to follow; do not quietly pick one.

## 3. Find the existing component before building

Look where the guidelines say shared components live: the design system
package's exports and docs, and the app's own shared UI directory. Reuse the
component, token, spacing and typography scale, or interaction pattern that
already exists. Extend an existing component with a prop before forking it.
A new shared component belongs in the design system package, with whatever
story or doc the project keeps for its components, before the app uses it.

## 4. Apply while editing

- Use tokens only for color, spacing, radius, and type; no new raw values
  where the project has a token.
- Match the states the guidelines define for the pattern (hover, focus,
  active, disabled, loading, empty, error) when the change introduces or
  alters them.
- Put feedback on the surface the guidelines assign to it (inline field
  error, blocking error screen, toast), and keep the action count and
  primary-action rules the guidelines set for each surface.
- Keep responsive behavior, accessibility expectations (labels on icon-only
  controls, keyboard reach, reduced motion), and copy rules (spelling,
  casing, vocabulary) consistent with the guidelines.
- When the request conflicts with a requirement, raise it before editing
  rather than silently picking one.

## 5. When the guidelines are wrong or silent

If a rule is wrong for the case at hand, or the document says nothing about
something the task needs, say so in the response and propose the change as a
one-line edit to the guidelines file in the same change. The document is
meant to grow from real work, not to be worked around.

## 6. Hand over

Note in the task summary which guideline sections were applied, which design
source was followed, and any recommendation deliberately not followed. The
`sf:ui-review` skill checks the finished change against the same document.
