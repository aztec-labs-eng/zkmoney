---
category: Status & Feedback
---

The mark on the corner of an activity tile or avatar, as Figma's Activity page (2601:52619) draws
it: an 18px disc inside a 2px ring in `--badge-ring`, the page's own color, so it reads as cut out
of the tile. It sits 2px past the 44px tile's bottom-right corner; put it inside a positioned tile.
Every state has the same size and ring:

- `progress`: a 12px crescent on `--badge-progress` that turns with the design system's spinner and
  stays still under reduced motion, while an entry is still running ("Sending…").
- `failed`: a 12px cross on `--badge-failed`, once an entry failed.
- `waiting`: the filled clock in `--tile-wait` on `--badge-waiting`, while an entry waits on the
  user, such as a deposit that needs a manual sweep.
- `brand`: a 12px direction `icon` on the brand gradient, on a cross-chain avatar ("tray-withdraw"
  for a withdrawal to Ethereum).

Give it a `label` so a screen reader hears the state; without one it is hidden from them.
`ActivityFeedRow`'s `badge` draws it.
