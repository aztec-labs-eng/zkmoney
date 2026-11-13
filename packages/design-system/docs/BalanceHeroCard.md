---
category: Payments
---
The page's total on one card: the whole part of the `amount` at 48px with its `fraction` (".9552") small and muted on the same baseline, a `caption` 12px below, and the page's `actions` as large `HomeQuickActionsRow` tiles on the right. `children` render full width under the balance.

`loading` puts a `SkeletonBlock` where the amount goes (wrap the card in `Shimmer` for the sweep); `busy` keeps the last amount but dims it and sets `aria-busy`, for a balance that is syncing. `amountTestId` lands on the amount for e2e.

The card measures itself: below 640px wide (`--breakpoint-phone`) the tiles move under the amount and spread across the card.
