---
category: Rows & Lists
---

Status rows in one card, as Paper p-D-0 224A-4 and p-7-0 c24LX draw a day of activity:
`--surface-card` with 16px corners, each row 12px over and under and 16px in from the card's sides,
and a `--border-hairline` divider between rows that runs the card's full width, as Paper
01M90XKNP5ZJ91DYCJ72SGT4T8 bHN4 draws an asset's Activity. It is the one hairline color every
divider and outline uses.

Use it for every list of status rows: a day on Activity, the Wallet page's latest activity,
Requests' received and sent lists, Paylinks, Savings' activity and an asset's Activity. A pointer
over a row lights it across the card's full width, with the card's corners on the first and last
row, and the dividers above and below it fade to `--border-row-hover`; a pointer over a row's button
lights only the button. Keep an `EmptyState`
outside the group.
