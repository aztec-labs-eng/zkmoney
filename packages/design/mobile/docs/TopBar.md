---
category: Navigation
---
The phone shell's top bar, floating over the page under the safe area: the menu button, then the search. `scrolled` fades in the page's fill behind it once the page scrolls under it, with a short gradient below the fill so the page fades out under the bar's edge. The strip above the bar, under the status bar, is always filled, so a fast scroll never shows the page there before the fill fades in.

A page under it starts `layout.pageInset` below the safe area's top, clear of the bar. The bar's row stands at the page's sides (`usePageSides`): inside the safe area's left and right insets, such as iPhone Duo's side rail, and in line with the page's centered column on a wide window.
