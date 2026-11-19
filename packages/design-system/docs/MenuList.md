---
category: Rows & Lists
---

A card of destinations: `MenuList` is a `<ul>` on `--surface-faint` with a `--border-card` outline
and hairline dividers, and each `MenuListRow` is a 72px row with a 40px icon disc, a 16px title over
a 13px subtitle, an optional trailing `value` and a chevron.

`valueTestId` and `valueBusy` land on the trailing value, for a test that reads a balance and for a
balance that is still being read. With `valueBusy` the value shimmers like `BalanceHeroCard`'s busy
amount (`zkm-glyph-shimmer`, `aria-busy`), and with no `value` yet a shimmering placeholder stands
in for it.

`leading` replaces the icon disc with any node of the same size, such as a contact's avatar or a
holding's coin.

`badge` leads the subtitle line, such as a small `ComingSoonPill` reading "New" on a vault just
added to Savings: the pill keeps its size, centers on the line and sits `--space-8` from the
subtitle, which still ends in an ellipsis.

A focused row draws `--focus-ring` inside its edges, and the first and last rows take the card's
rounding so the ring follows it.

`onClick` makes the row a button with a hover fill and shows the chevron (`chevron` overrides that).
`subtitleTone="positive"` colors the subtitle green, for what an account earns. `dimmed` is for a
section that is not open yet: its labels drop to 60%, the chevron goes, and the row stops being
interactive. `comingSoon` marks such a section with a label instead: a neutral `ComingSoonPill` at
the end, no chevron, not interactive, labels at full strength. `iconTone="brand"` puts the glyph on
an 8px-radius brand-gradient tile instead of the neutral disc, as Portfolio's accounts do.

`control` puts an interactive control at the end, such as a `GradientToggle` (give it an
`ariaLabel`) or a `SegmentedControl`; a row with a control is never a button itself. `footer` goes
under the subtitle, such as a "3 pending" `PillButton`. `external` swaps the chevron for an
external-link mark, for a row that opens a page outside the wallet.

`density="compact"` on the `MenuList` is the settings list: 64px rows, a 32px disc on
`--surface-disc`, a 16px medium title that wraps rather than ending in an ellipsis, an 11px
subtitle, and a 14px value in the secondary color that ends in an ellipsis when it runs out of room.

`disabled` keeps a row with `onClick` a button but disables it: no chevron, no hover, and in the
cards layout its glyph and labels fade like a `comingSoon` row's, for a way that waits on something,
such as a fee still being read.

`layout="cards"` on the `MenuList` drops the outline and hairlines and draws each row as its own
`--radius-12` card on `--surface-card`, `--space-8` apart, as the ways to add funds under "How are
you sending it?". There a `comingSoon` row fades its glyph and labels to 50% and keeps its pill
bright, for a way not open on the picked network.

`tight` sets the gaps of the Activity page's entry cards: 14px from the icon to the labels and 12px
before the value and the chevron, in place of 16px. Other lists keep the default.

`wrap` lets the title and subtitle run onto more lines, for a row whose subtitle is a sentence that
must be read whole, as the Contacts entry for requests from people not in your contacts.

`titleBadge` puts a small chip beside the title, as "Not in your contacts". `stack` moves the value
and control under the labels on a phone, across the row's full width, as a request's amount with its
Decline and View.

Use it for Portfolio's accounts, Payments' verbs, the Contacts lists and the Settings sections.
Without `wrap`, on a phone the title and subtitle end in an ellipsis rather than wrapping. For a
list of holdings with yields use `HoldingRow`.
