---
category: Rows & Lists
---

A status in a contact row's place, such as a lookup that is running or a search that found no one.
It keeps `ContactRow`'s 40px avatar column, its two lines of text and its height, so a list that
swaps a status for a result, or one status for another, moves nothing. Without a `subtitle` its line
stays empty, so the title sits where a contact's would. `leading` sits centred in the avatar column:
a spinner smaller than an avatar, or a 40px `IconCircle`.
