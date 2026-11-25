---
category: Navigation
---

One side-navigation entry: a 44px button with a 16px glyph and a 14px label in `--text-secondary`.
`selected` fills it, brightens the label to `--text-primary` and marks it `aria-current="page"`.

`comingSoon` takes the label of a neutral `ComingSoonPill` shown at the trailing edge, for sections
that are visible but not live. `badge` takes any other trailing node, such as an `AlertBadge`.

Inside a `SideNavExpandable` the same component is the sub-entry; the expandable indents it. Under a
non-collapsible `SideNavExpandable` pass `sub`: a 36px row with a 10px radius and a 14px medium
label, indented 36px so its glyph sits under the header's label, 4px from the next sub-entry.

`count` shows a 20px pill in `--accent-indigo` at the trailing edge with the number in on-brand
white, and nothing at zero, such as the open received requests on Requests. The number is hidden
from screen readers; pass `countLabel` (such as "3 waiting on you") and the button is described by
it, so its accessible name stays the label.
