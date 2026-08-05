---
title: Callout
category: Status & Feedback
---
Inline notice card for explanations, warnings, and honest dead ends. `tone` picks the accent:
`info` (bluegrey), `success` (green), `warning` (amber), `danger` (pink); the accent tints the
icon, a faint surface wash, and the hairline ring while the body copy stays secondary, so even a
danger callout reads calm rather than alarming. Each tone has a default icon; override with `icon`.

Give it a short `title` and put the explanation in `children`. The optional `action` slot renders
under the body for a follow-up (a dark `PrimaryGradientButton`, a link). Use `Callout` for
persistent in-flow context; use `Toast` for transient operation feedback.
