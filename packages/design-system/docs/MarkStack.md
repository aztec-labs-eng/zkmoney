---
category: Avatars
---

A row of overlapping 64px marks, each 50px right of the last, for what a section holds and what is
coming to it, as the More coming soon card on Investments. A held mark shows its own `art`, such as
a coin's logo, solid. A coming mark is a 58px disc in its slot, filled with the page color
(`--surface-canvas`), with a 1.5px dashed edge in the disabled ink (`--brand-disabled-text`) and its
24px `icon` in the secondary ink. The stack shows at most four marks, and the last is always a plus
for more, so pass the held marks, then the coming ones.

`label` names the whole stack for a screen reader, which reads it as one image. Put it in a
`ComingSoonCard`'s `art`.
