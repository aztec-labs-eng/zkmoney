---
category: Navigation
---
The phone shell's top bar, floating over the page under the safe area: the menu button, then the search. It never casts a shadow, as an iOS navigation bar does.

From iOS 26, the page's content blurs and fades as it scrolls under the bar. This is UIKit's scroll edge effect in its soft style, with no fill and no line along the bar's lower edge, which the app's `@obsidion/scroll-edge-effect` module draws for `scrollView`, the page's scroll view, over a band as tall as the bar. The bar's glass then shows what lies under it, as Apple's layout guidance asks: a scroll edge effect under floating controls, never a fill.

Where the phone has no Liquid Glass, Android and iOS before 26, the bar fills in instead, and the module never loads. `scroll` is the page's scroll offset as an `Animated.Value`, which the page's `Animated.ScrollView` sets with a native-driver `Animated.event`. The bar's fill, the page's color and grain, fades in over the first 8 points the page scrolls, the distance before the page reaches the bar's lower edge, with a hairline along that edge in the divider color. At rest the bar shows neither. The fill follows the offset on the UI thread, never a timer, so a fling can't outrun it. The strip above the bar, under the status bar, is always filled, for a fixed page that scrolls itself without moving `scroll`.

A page under it starts `layout.pageInset` below the safe area's top, clear of the bar. The bar's row stands at the page's sides (`usePageSides`): inside the safe area's left and right insets, such as iPhone Duo's side rail, and in line with the page's centered column on a wide window.
