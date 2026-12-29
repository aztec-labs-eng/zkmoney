---
category: Navigation
---

A row of 14px capsules that filter a list, as All, Wallet, Savings and Requests on Activity. Each
chip is a toggle button with `aria-pressed`, and the row wraps on a narrow screen.

It has three modes, and the props allow exactly one. `value` with `onChange` selects one chip at a
time. Adding `allowDeselect` lets a press on the selected chip clear it, calling
`onChange(undefined)`, for a choice where no chip means all, as Account in the filter panel (neither
Wallet nor Savings means both). `values` with `onToggle(value)` presses any number of chips on and
off, as Type and Status; the caller adds or removes the value.

`variant="outline"` is the filter panel's look: 6px by 14px capsules on a faint fill, the selected
one on a lighter fill with a `--border-selected` outline. The default `"fill"` is the row over a
list. An option's `trailingIcon` puts a 13px `--text-secondary` glyph after its label, as the
`edit-line` pencil on a chosen custom range ("1 Nov – 13 Nov").

`ariaLabel` names the row as a group. Inside a `FilterSection`, leave it out: the section's label
already names the group.

Use it to filter one list by category, or as the controls of a `FilterSection`. For two views side
by side, use `SegmentedControl`.
