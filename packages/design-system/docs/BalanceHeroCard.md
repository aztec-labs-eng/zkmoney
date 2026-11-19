---
category: Payments
---

The page's total on one card: the whole part of the `amount` at 48px with its `fraction` (".9552") small and muted on the same baseline, a `caption` 12px below (`captionTone="positive"` colors it green, for what Savings earns), and the page's `actions` as large `HomeQuickActionsRow` tiles on the right. `children` render full width under the balance.

`buttons` replaces the tiles with large `PillButton`s (`size="lg"`, each at least 170px) under the amount and drops the card around the figure, as Version D's Wallet with New payment and Add funds. Below 440px the pair stretches across the column, half each.

`loading` is for no figure yet: a shimmering `SkeletonBlock` the amount's height stands in for it, so nothing reads as a final "$0.00" and nothing jumps when the figure lands. `busy` is for a known figure still being read, such as a balance whose deposits are syncing: the amount keeps its place and the `zkm-glyph-shimmer` light sweeps through its muted glyphs. Both set `aria-busy` on the figure's column, and under reduced motion both hold still, muted. `amountTestId` lands on the amount for e2e.

The card measures itself: below 440px of content width, narrower than the amount and three tiles need side by side, the amount and caption center and the tiles move under them and spread across the card. A desktop card sharing its row with an `InviteCard` (552px) keeps the side-by-side layout. Five tiles shrink to share the card's width, square with 12px captions. A caption never wraps, so a long one such as "Move to Wallet" widens its tile on desktop.
