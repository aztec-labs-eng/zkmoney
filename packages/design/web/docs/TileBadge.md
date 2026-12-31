---
category: Status & Feedback
---

The mark on the corner of an activity tile or avatar, as Paper's activity rows (p-7-0 c24LX,
p-D-0 224A-4) draw it: an 18px disc inside a 2px ring in `--badge-ring`, the activity row's own fill, so it
reads as cut out of the tile. It sits 4px past the tile's bottom-right corner; put it inside a
positioned tile. Every state has the same size and ring, and its glyph is Paper's 12px mark:

- `progress`: a 12px notched circle in `--badge-progress-ink` on the `--badge-progress` tint that turns
  with the design system's spinner and stays still under reduced motion, while an entry is still
  running ("Sending…").
- `failed`: a 12px cross in `--badge-failed-ink` on the `--badge-failed` tint, once an entry failed.
- `waiting`: the clock in `--tile-wait` on `--badge-waiting`, while an entry waits on the user or
  the network, such as a deposit that needs a manual sweep or a delayed Savings move.
- `recovery`: a 12px warning triangle in `--badge-failed-ink` on the `--badge-failed` tint, for an
  entry that needs recovering: any deposit, withdrawal or Savings move whose status reads "Needs
  recovery".
- `brand`: a 12px direction `icon` on the brand gradient, on a cross-chain avatar ("tray-withdraw"
  for a withdrawal to Ethereum).

Give it a `label` so a screen reader hears the state; without one it is hidden from them.
`ActivityFeedRow`'s `badge` draws it.
