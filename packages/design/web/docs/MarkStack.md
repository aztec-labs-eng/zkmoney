---
category: Avatars
---

A row of overlapping 64px slots on `--surface-faint`, each 50px right of the last and under it, so the first sits on top, for what a section holds and what is coming to it, as the More coming soon card on Investments. Each slot holds a 58px disc, so a 3px ring parts it from the mark under it. A held mark's disc is its own `art`, such as `AztecMark` or a coin's logo, clipped to the circle. A coming mark's disc is filled with the page color (`--surface-canvas`), with a 1.5px dashed edge in the disabled ink (`--brand-disabled-text`) and its 24px `icon` in the secondary ink. The stack shows at most four marks, and the last is always a plus for more, so pass the held marks, then the coming ones.

`label` names the whole stack for a screen reader, which reads it as one image. Put it in a
`ComingSoonCard`'s `art`.
