---
category: Foundations
---

One brand-gradient button setup, set once in `styles.css`: the `zkm-gradient-button` class. Every
gradient button wears it over its own shape and size, so they all fill the same way: the gradient is
the whole button, with no border or ring, the on-brand ink for its label and glyph, and
`--zkm-hover-base` so a hover keeps the gradient under the fill.

It is what `PrimaryGradientButton` (the default `buttonStyle`), a row's `actionStyle: "gradient"`
action in `ActivityFeedRow` and `ActivityListRow`, `PillButton`'s `tone="brand"`, `PaymentBubble`'s
primary action, `InviteCard`'s Share and `TopNavIconButton`'s `variant="brand"` render. A wallet
button the components do not cover adds the class and keeps only its own size and shape.

A gradient pill has no edge, so `PillButton`'s brand tone (at `size="md"`) turns the 1px its neutral
sibling spends on a border into padding, and View stays the size of Decline beside it.
