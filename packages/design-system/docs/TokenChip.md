---
category: Status & Feedback
---

A small capsule naming the token a step works on and the network it is on, as "DAI on Ethereum" over
the Add funds steps (frame `2891:68503`). It is 30px tall on `--surface-chip-soft`, a 7% ink fill,,
with the token's 20px icon carrying the network's 10px mark at its lower right, and a 12px semibold
label that ends in an ellipsis when it runs out of room.

`onClick` makes it a button with a hover fill, as the chip that opens the network and token picker
again; give it an `ariaLabel` that says so. Without `onClick` it only names them.

The icons are nodes, so the app passes its own token and chain icons.
