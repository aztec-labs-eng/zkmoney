---
category: Rows & Lists
---

One row of a list to pick one from, as the names on a split: a 32px initial avatar, the name, the
value at the end (an amount) and a radio after it (the shared `zkm-radio` disc, as the withdrawal speed cards draw it), on the card fill with 16px corners. The rows of
one list form a radio group: each is a `radio` button.

The picked row takes a 2px indigo edge, the indigo avatar and the filled radio. A row with no
`onPick` is done, as a share already paid: no fill, a hairline edge, the avatar and name dimmed, its
value (as "Paid") in green and no radio. `leading` takes the avatar's place, as the link icon of a
place anyone can take, and `value` may be left out. `detail` sets a line under the name, as a
zk.money name under the name someone goes by. `action` puts a button at the end in place of the
radio, as the brand Pay pill on an open place picked by its amount; the row itself is then not a
radio.

Its title and subtitle take the row text tokens for a 32px avatar, `--row-32-*` in `styles.css`: a
14px title on an 18px line, no gap and a 12px subtitle on a 16px line.
