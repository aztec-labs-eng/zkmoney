---
category: Rows & Lists
---
**Proposed, for design review.** The desktop table of card transactions: a head row of four columns, then captioned groups of rows. The first three columns are text, and the last is a right-aligned amount; a `+` amount renders green. Pass `tone: "pending"` for the group whose amounts count toward the held balance: its caption is orange. Each row is a button, and `onRowClick` gets its id.

The phone layout lists the same rows with `ActivityListRow`. It stays proposed until a designer approves it.
