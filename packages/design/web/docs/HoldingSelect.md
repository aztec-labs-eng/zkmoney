---
category: Rows & Lists
---

The holding a flow moves through, such as the vault a Savings move goes to: its coin, its symbol
beside a `RatePill size="xs"`, and what it earns, in a card ringed by the brand gradient. `onChange`
with `changeLabel` adds a "Change" chip that opens the choice; leave it out when there is only one
holding to pick. When the choice opens in place, as a list under the card, `expanded` says whether
it is showing, which turns the chip's chevron up, and `changeRef` takes the chip, so focus can go
back to it when the list closes. `ring={false}` gives the card a plain hairline instead of the ring,
for the side a move leaves when the side it lands on carries the ring. `changeTestId` names the chip
for tests.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
