---
category: Rows & Lists
---

A status in a contact row's place, such as a lookup that is running or a search that found no one.
It keeps `ContactRow`'s 40px avatar column, its text and its height, so a list that swaps a status
for a result, or one status for another, moves nothing. Without a `subtitle` the title sits centred
on the leading mark, and the row still holds a contact's height. `muted` gives the title the
secondary color, for a status that waits, such as "Looking up…". `leading` sits centred in the
avatar column: a spinner smaller than an avatar, or a 40px `IconCircle`.

Its title and subtitle take the row text tokens for a 40px avatar, `--row-40-*` in `styles.css`: a
16px title on a 20px line, a 4px gap and a 12px subtitle on a 16px line.
