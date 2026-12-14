---
category: Rows & Lists
---

One transaction in the activity feed. The amount string is signed: a `+` prefix renders green
(credit). `statusLabel` drives the little colored badge under the amount (Pending / Unclaimed / You
owe / Failed / Cancelled / Replaced / Refunded / Expired). Paylink and bridge rows use
`avatarIcon="link"` or `avatarIcon="wallet"` instead of the contact avatar: the glyph in the primary
text color on the neutral `--activity-tile` disc, as `ActivityFeedRow` draws its tile. The card
takes the same `--surface-activity-row` fill and `--border-activity-row` outline. Rows that need
user action (claim, pay, share, cancel) take `actions` — the primary action uses
`actionStyle="gradient"`, secondary "neutral".

Stack rows in a plain vertical list with 8px gaps on the dark canvas.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
