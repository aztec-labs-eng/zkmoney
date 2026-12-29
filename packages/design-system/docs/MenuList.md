---
category: Rows & Lists
---

A card of destinations: `MenuList` is a `<ul>` on `--surface-faint` with a `--border-card` outline
and hairline dividers, and each `MenuListRow` is a 72px row with a 40px icon disc, a 16px title over
a 12px subtitle, an optional trailing `value` and a chevron.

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

`onClick` makes the row a button with the shared hover fill (see Hover) and shows the chevron
(`chevron` overrides that). `subtitleTone="positive"` colors the subtitle green, for what an account
earns. `dimmed` is for a section that is not open yet: its labels drop to 60%, the chevron goes, and
the row stops being interactive. `comingSoon` marks such a section with a label instead: a neutral
`ComingSoonPill` at the end, no chevron, not interactive, its title, subtitle and value at 60% while
the icon and the pill stay at full strength (Figma 2601:39086, Invest and Pots). `iconTone="brand"`
puts the glyph on an 8px-radius brand-gradient tile instead of the neutral disc, as Portfolio's
accounts do.

`action` puts a control in the value's place on a row that opens, such as a `PrivacyRating` that
opens its explainer: a tap on it runs the action, and a tap anywhere else opens the row.

`control` puts an interactive control at the end, such as a `GradientToggle` (give it an
`ariaLabel`) or a `SegmentedControl`; a row with a control is never a button itself. `footer` goes
under the subtitle, such as a "3 pending" `PillButton`. `external` swaps the chevron for an
external-link mark, for a row that opens a page outside the wallet.

`density="compact"` on the `MenuList` is the settings list: 64px rows, a 32px disc on
`--surface-icon` like every row's glyph disc, a 14px medium title that wraps rather than ending in
an ellipsis, a 12px subtitle, and a 14px value in the secondary color that ends in an ellipsis when
it runs out of room.

`tight` sets the gaps of the Activity page's entry cards: 14px from the icon to the labels and 12px
before the value and the chevron, in place of 16px. Other lists keep the default.

`wrap` lets the title and subtitle run onto more lines, for a row whose subtitle is a sentence that
must be read whole, as the Contacts entry for requests from people not in your contacts.

`titleBadge` puts a small chip beside the title: a string as "Not in your contacts", or a node such
as a "New" `ComingSoonPill`. `stack` moves the value and control under the labels at or below
`--breakpoint-compact` (960px), across the row's full width, as a request's amount with its Decline
and View (Figma 2637:51110): beside a side navigation the title, its badge, the value and two
buttons no longer fit on one line.

Use it for Portfolio's accounts, Payments' verbs, the Contacts lists and the Settings sections.
Without `wrap`, on a phone the title and subtitle end in an ellipsis rather than wrapping. For a
list of holdings with yields use `HoldingRow`.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.

The compact density's 32px disc and its text take the row text tokens for a 32px avatar,
`--row-32-*` in `styles.css`: a 14px title on an 18px line, no gap and a 12px subtitle on a 16px
line.
