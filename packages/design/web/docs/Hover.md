---
category: Foundations
---

One hover effect for everything a pointer can click, set once in `styles.css`: the `--surface-hover`
token (ink at 4%, 2% in the light theme, so it follows the theme and the on-brand ink) laid over the element as a
background image. Because it is a layer and not a replacement, a card keeps its own tint underneath
and lightens by the same step as a bare row. An element painted with a gradient names that gradient
in `--zkm-hover-base` so it stays under the fill, as every `zkm-gradient-button` does (see
GradientButton).

Add the `zkm-hover` class to the clickable element. It also sets the pointer cursor. The rule is
doubled (`.zkm-hover.zkm-hover`) so it wins over a component's own `background` shorthand, such as a
gradient button's or a selected chip's. The fill applies only under `@media (hover: hover)`, so a
tap on a phone never leaves a row lit, and never on a disabled or `aria-disabled` element. These
carry it: `MenuListRow` with `onClick` (Requests, Paylinks, the Accounts list), `PillButton` ("New
request", "Create link"), `VaultCard` with `onClick`, `TopNavIconButton` (the bell, the QR button,
the phone's account and menu buttons), `AccountPill`, `InviteCard`'s two capsules, `FilterChips` and
`ActiveFilters` (Contacts' kinds, Activity's applied filters), every `ActivityFeedRow` and
`ActivityListRow` action, `PaymentBubble`'s openable body and actions, `PrimaryGradientButton` in
every style, `PageHeader`'s balance toggle, `PrivacyRating` as a button, `SegmentedControl` segments
and `GradientToggle`.

Two surfaces take the fill on a card around their button, from rules in the same block:
`ActivityFeedRow` fills its whole card when its row button is under the pointer, with or without
actions beside it, and `HomeQuickActionsRow` fills a quick action's tile, not tile and caption
together, which covers the five buttons in `BalanceHeroCard`.

A control with `aria-expanded="true"` keeps the same fill on every device while its popup or menu is
open, so the notifications bell and the account button show they are open, and the visible state
follows the accessible one.

Do not write a local `:hover` background for a clickable surface; add `zkm-hover` instead. A text
link, such as `SectionHeader`'s "View all" or `PageHeader`'s back link, is not a surface: it has no
hover at all, no fill and no color or underline change. The story `Foundations/Hover` shows each
surface to point at.
