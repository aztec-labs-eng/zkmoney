---
category: Navigation
---

The filters applied to a list, under the page header: a 13px capsule for each item on an
`--surface-icon` fill with a 12px close glyph, then a "Clear all" text button. The row wraps, so on
a desktop column "Clear all" ends the line and on a phone it drops to its own line.

Each capsule is one button that calls `onRemove(value)`, the whole capsule being the target. Its
visible text is only the filter, so `removeLabel(label)` gives its accessible name, such as "Remove
Savings"; the caller owns the copy. `ariaLabel` names the row as a group, such as "Applied filters".
The row does not move focus after a removal; the caller can focus the next capsule or the Filters
trigger.

Show it only while at least one filter applies. The editable filters themselves live in a
`FilterPanel` behind the Filters `PillButton`.
