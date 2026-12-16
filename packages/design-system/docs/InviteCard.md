---
category: Cards
---

A referral offer on `--surface-faint` with a `--border-card` outline and a 16px radius: a user-plus
glyph in a 32px `--avatar-other` disc, an avatar's neutral fill,, a 14px `title` over a 12px `body`,
then two 30px capsules (6px over and under, 20px either side, Figma 2601:39557), a neutral Copy link
with a copy glyph and a brand-gradient Share with an arrow-square-out glyph. The capsules share the
card's width, so the card fits a 244px column beside a `BalanceHeroCard` and a phone's full width
alike.

The card holds no state: the caller passes the labels, so a copied or shared confirmation is a label
change, and `onCopy` and `onShare` do the work. `layout="row"` puts the glyph and copy on the left
and the two capsules on the right, in one line. `link` then shows the link in the copy capsule, and
`copyLabel` becomes that capsule's accessible name. Below 640px the capsules wrap under the copy at
full width.

`copied` turns the copy capsule's icon to a check, so a copy shows even when the capsule shows the
link and its label is only the accessible name.

Use the card for Invite friends on Portfolio, and the row on Wallet.

Its title and subtitle take the row text tokens for a 32px avatar, `--row-32-*` in `styles.css`: a
14px title on an 18px line, no gap and a 12px subtitle on a 16px line.
