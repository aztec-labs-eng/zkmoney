---
category: Rows & Lists
---
A card of destinations: `MenuList` is a `<ul>` on `--surface-faint` with a `--border-card` outline and hairline dividers, and each `MenuListRow` is a 72px row with a 40px icon disc, a 16px title over a 13px subtitle, an optional trailing `value` and a chevron.

`valueTestId` and `valueBusy` land on the trailing value, for a test that reads a balance and for a balance that is still being read. With `valueBusy` the value shimmers like `BalanceHeroCard`'s busy amount (`zkm-glyph-shimmer`, `aria-busy`), and with no `value` yet a shimmering placeholder stands in for it.

`onClick` makes the row a button with a hover fill and shows the chevron (`chevron` overrides that). `subtitleTone="positive"` colors the subtitle green, for what an account earns. `dimmed` is for a section that is not open yet: its labels drop to 60%, the chevron goes, and the row stops being interactive. `comingSoon` marks such a section with a label instead: a neutral `ComingSoonPill` at the end, no chevron, not interactive, labels at full strength. `iconTone="brand"` puts the glyph on an 8px-radius brand-gradient tile instead of the neutral disc, as Portfolio's accounts do.

Use it for Portfolio's accounts and Payments' verbs. On a phone the title and subtitle end in an ellipsis rather than wrapping. For a list of holdings with yields use `HoldingRow`.
