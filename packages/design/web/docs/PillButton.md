---
category: Buttons
---

A small glass capsule with a 12px label, as "View all" beside a section title or "New request" at
the end of a page title. `icon` puts a 12px glyph before the label and `trailingIcon` one after it;
the padding is wider on the side without a glyph. `size="md"` is the larger capsule, a 14px label
and a 16px glyph with 6px over and under, 20px either side and an 8px gap, as Figma's Button draws
it (2601:39557, 3297:4729), for a page's own action in `PageHeader`'s `trailing` where the frame
asks for it, as "Add contact +". `tone="brand"` makes it the gradient button (`zkm-gradient-button`,
see GradientButton), at `size="md"` the size of the neutral pill beside it, as View beside Decline
on a request row; `disabled` dims it while its action runs, as Decline all.

`size="control"` is the 32px capsule on the brighter `--surface-segment-selected` fill, with a 14px
label and a 16px glyph, for a control that opens a panel over the page, as the Activity "Filters"
pill with the `equalizer-line` glyph. `count` adds a small brand capsule (`CountBadge size="sm"`)
after the label, as the number of filters applied; set `ariaLabel` to say what it counts, such as
"Filters, 3 applied". `ariaExpanded`, `ariaControls` and `ariaHasPopup` pass through to the button
for a trigger of a `Popover` or menu.

`iconOnly` shows just `icon` in a round capsule and makes `label` its accessible name, as Export CSV
in the phone Activity header, where the title needs the room.

Every size takes the shared hover fill (see Hover). Use it for a light secondary action in a header
or card. A screen's main action is `PrimaryGradientButton`.
