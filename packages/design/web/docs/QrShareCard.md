---
category: Cards
---

A code beside what it is for, as New request's "Scan or share" card: a white tile on the left holds
the `code` the caller draws (a QR with a mark in its middle), and the right column stacks the
`title`, the `body` in the secondary color, and an `expandLabel` link with a QR glyph. The tile is a
button named by `codeLabel`; it and the link both call `onExpand`, which shows the code full screen.

With `shareLabel` and `onShare` a second link with a share glyph sits beside it, 16px away, as Split a bill's "Share".

The tile is white in every theme (`--qr-surface`), so any camera reads the code. It is 160px on
wider screens and 132px on a phone.

`pending` is the state before a code exists: the tile breathes and both controls are disabled.

Use it where a code is the way to pay or connect and the page also offers the same link as a button.
A code that fills a sheet on its own belongs in that sheet, not in this card.
