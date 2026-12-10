---
category: Rows & Lists
---

One transaction in the activity feed. The amount string is signed: a `+` prefix renders green
(credit). `statusLabel` drives the little colored badge under the amount (Pending / Unclaimed / You
owe / Failed / Cancelled / Replaced / Refunded / Expired). Paylink and bridge rows use
`avatarIcon="link"` or `avatarIcon="wallet"` instead of the contact avatar: the glyph in the primary
text color on the neutral `--activity-tile` disc, as `ActivityFeedRow` draws its tile. The card
takes the same `--surface-activity-row` fill and `--border-activity-row` outline. Rows that need user
action (claim, pay, share, cancel) take `actions` — the primary action uses
`actionStyle="gradient"`, secondary "neutral".

Stack rows in a plain vertical list with 8px gaps on the dark canvas.

Its title and subtitle follow the row text standard beside a 40px avatar: `--row-title-line-height`
(20px), `--row-text-gap` (4px) and `--row-subtitle-line-height` (16px), 40px in all.
