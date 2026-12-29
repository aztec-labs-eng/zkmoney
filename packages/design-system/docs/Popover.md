---
category: Sheets & Modals
---

A non-modal panel that drops 8px below its trigger, aligned to the trigger's end edge, holding any
content: a 340px (`--popover-width`) `--surface-menu` card with a `--border-solid` outline,
`--radius-16`, `--shadow-menu` and 20px padding, layered above the page at the same z-index as
`DropdownMenu`. Its height stops 16px above the bottom of the window and the content scrolls inside
it; a `FilterPanel` keeps its header and footer in view and scrolls only its sections. On a window
narrower than the panel it shrinks to fit.

It is controlled: pass `open` and `onClose`, wrap the trigger in it as `children`, and give the
trigger `aria-expanded`, `aria-controls={id}` and `aria-haspopup="dialog"` (`PillButton` takes
`ariaExpanded`, `ariaControls` and `ariaHasPopup`). Name the panel with `ariaLabel`, or with
`ariaLabelledBy` pointing at a heading inside it, such as `FilterPanel`'s `titleId`.

The panel is a `role="dialog"` without `aria-modal`. Opening moves focus to its first focusable
control. Escape closes it and returns focus to the trigger. A pointer press outside the trigger and
panel closes it. Tab moves through the panel in page order and does not wrap: tabbing past its last
control, or anywhere else outside it, closes it, as `DropdownMenu` does, and Shift+Tab from the
first control goes back to the trigger with the panel still open.

Use it for a desktop panel of controls under a page action, as the Activity filters under the
Filters pill. On a phone, host the same content in a bottom sheet. For a list of actions, use
`DropdownMenu`.
