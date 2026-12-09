---
category: Surfaces
---
A surface of the platform's Liquid Glass, from iOS 26: what lies under it shows through, tinted and bent at its edges. `interactive` makes the glass answer a touch, for a surface that is a button, and the button then skips its usual dimming while pressed. Its `style` gives it its shape, such as a `borderRadius`. Where the phone has no Liquid Glass, Android and iOS before 26, it is a plain surface in `fill`, so a component keeps its usual look there. `liquidGlass` says which of the two the phone draws.

Use it for the controls that float over the content, such as a search field or a round button, and keep the content on its own fills: over a blur, glass on a card or a capsule hides its edges, and the card reads as a loose icon. UIKit draws no glass under a parent faded below full opacity, and doesn't draw it once the parent fades back in, so fade what lies around the glass, never a parent of it.
