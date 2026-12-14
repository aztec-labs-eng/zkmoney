---
category: Navigation
---

A capsule of two or three segments that switches the list under it, as Received and Sent beside the
Requests heading. The selected segment sits on a lighter capsule; the others read in the secondary
color. It renders as a `tablist`, so each segment is a `tab` with `aria-selected`. Only the selected
segment is in the Tab order; the Left and Right arrow keys move to the previous or next segment and
select it, and Home and End select the first and last.

An option can lead with an `icon`, and `selectedIcon` swaps it while the option is selected (an
outline sun, a filled moon).

`variant="brand"` is the larger control a setting uses, as Appearance's Light and Dark: a 2px-padded
track, 14px labels, and the selected segment on the brand gradient.

`fill` spans the control across its container, each segment an equal share with its label centered,
as New request's "Who from?" (`A contact` / `Anyone`). With `variant="brand"` it is 40px tall. A
filled control draws the selected look as a thumb under the segments, which slides to the chosen
one.

Pointing at a segment turns its label to the primary color; it lays no fill over the segment.

Use it to switch between views of one list, or between a setting's two or three values. To filter a
long list by several categories, use `FilterChips`.

`variant="pills"` sets each option apart as its own 40px pill on `--surface-faint`, or inside a grey block on its darker `--block-well`, spanning the
container in equal shares, the selected one on `--surface-segment-selected`, as the earnings
calculator's 1Y, 5Y, 10Y and 30Y.
