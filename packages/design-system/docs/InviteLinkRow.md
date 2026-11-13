---
category: Rows & Lists
---

A card row that offers a link to share, as the Wallet page's "Invite friends": an icon disc, a title
and a line of copy, then the link in a capsule that copies it and a brand-gradient Share capsule.
While `link` is undefined both buttons are disabled and the capsule shows `pendingLabel`. `copied`
swaps the copy glyph for a check. Below 640px the link and Share wrap under the copy at full width.

The row holds no state: the caller copies, shares and resets `copied`.
