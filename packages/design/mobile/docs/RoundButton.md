---
category: Buttons
---
A round tile holding an icon. At its default 44 points it is a page's back, with a 4-point reach beyond its edge. A sheet's back and close set `size` to 36 points. `big` is the top bar's 40-point square with 12-point corners. `tone` `brand` sets it on the action gradient, as the menu's button. `control` gives it the control fill, so it stands out on a tile, as a stepper's − and + do.

`label` is what VoiceOver reads, since the button shows no text.

`dot` puts a dot on its corner, as the top bar's bell has for an unread notification and Activity's Filters has while filters are on. A circle's dot sits farther in than a square's, so it stays inside the edge. The dot has no words of its own, so `label` says what it means.

With `glass` its tile is a `Glass` that answers the touch, as the top bar's scan and bell are: Liquid Glass in the tile's shape from iOS 26, with `big`'s 12-point corners or as a circle, where the button skips its usual dimming while pressed; earlier iOS and Android keep the tile's fill. While it is off, only its icon fades, since UIKit draws no glass under a faded parent.

`onGlass` is for a button that sits on Liquid Glass, as the face of a glass `Menu` does: from iOS 26 it leaves its fill to the glass, and earlier iOS and Android keep the fill. A contact page's ⋯ is one.
