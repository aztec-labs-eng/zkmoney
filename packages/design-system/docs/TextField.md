---
category: Forms
---

Labeled single-line input on the translucent dark field surface. `error` puts a message under the
field and paints the pink ring; `valid` paints the green ring once the value has checked out, such
as a pasted Ethereum address. `suffix` is fixed text after the value, such as ".zk.money" after a
tag. `onClear` shows a small clear button while the field holds a value. `trailing` takes any other
control, such as a paste chip.

While it is typed in, the box draws a 3px ring in the indigo accent (#5762EA), the
`--shadow-field-focus` token. That ring is the one text-field focus in the wallet and also its
keyboard focus indicator: `SearchField` draws it, and any other text box gets it by carrying the
`zkm-field-focus` class, as the wallet's amount, address, tag, note and settings boxes do. On a
`zkm-field-focus` box, the ring replaces the box's own border while the input inside has focus. A
box in the error or valid state keeps its pink or green border inside the ring.
