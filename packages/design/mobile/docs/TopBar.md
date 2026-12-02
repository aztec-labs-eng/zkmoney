---
category: Navigation
---
The phone shell's top bar, floating over the page under the safe area: the menu button, then the search. `scroll` is the page's scroll offset as an `Animated.Value`, which the page's `Animated.ScrollView` sets with a native-driver `Animated.event`. The bar's fill, the page's color and grain, fades in over the first 8 points the page scrolls, the distance before the page reaches the bar's lower edge, with a hairline along that edge in the divider color. At rest the bar shows neither, and it never casts a shadow, as an iOS navigation bar does. The fill follows the offset on the UI thread, never a timer, so a fling can't outrun it. The strip above the bar, under the status bar, is always filled, for a fixed page that scrolls itself without moving `scroll`.

A page under it starts `layout.pageInset` below the safe area's top, clear of the bar. The bar's row stands at the page's sides (`usePageSides`): inside the safe area's left and right insets, such as iPhone Duo's side rail, and in line with the page's centered column on a wide window.
