---
category: Sheets & Modals
---

A sheet's actions, pinned to the bottom of its scrolling card: when the content is taller than the
card, it scrolls under the actions, which stay whole and in view, with a short fade above them. At
the end of the scroll the content's last line sits fully above the actions. `SheetShell` draws its
primary and secondary in one.

Place it as the last child of the card that scrolls (`overflow-y: auto` with a `max-height`), and
set `--sheet-actions-inset` on that card to its bottom padding, which the actions then cover;
without it they rest above the padding. Pass `className` to size the bar in its host, for example to
stretch it across a card that centers its children.
