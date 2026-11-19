---
category: Cards
---

A referral offer on `--surface-faint` with a `--border-card` outline and a 16px radius: a contacts
glyph in a 32px disc, a 16px `title` over a 12px `body`, then two 34px capsules, a neutral Copy link
with a copy glyph and a brand-gradient Share with a share-box glyph. The capsules share the card's
width, so the card fits a 244px column beside a `BalanceHeroCard` and a phone's full width alike.

The card holds no state: the caller passes the labels, so a copied or shared confirmation is a label
change, and `onCopy` and `onShare` do the work. `layout="row"` puts the glyph and copy on the left
and the two capsules on the right, in one line. `link` then shows the link in the copy capsule, and
`copyLabel` becomes that capsule's accessible name. Below 640px the capsules wrap under the copy at
full width.

`shareIconOnly` on the row shows Share as a 28px round capsule with its glyph alone, `shareLabel` its accessible name. The row and the button sit on the blue `--surface-invite` fill with a `--border-invite` outline.

`layout="button"` makes the whole card one button: the glyph and copy, then a chevron, calling `onOpen`. `layout="sheet"` is the body of the sheet it opens: the title (24px) and body centered, the link in a full-width 48px copy capsule, a full-width `PrimaryGradientButton` Share, and `onClose`'s close button in the top corner. The host dialog draws the card.

Use the card for Invite friends on Portfolio, the row on Wallet's desktop, and the button with its sheet on Wallet's phone.
