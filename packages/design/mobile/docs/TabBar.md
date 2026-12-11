---
category: Navigation
---
The phone shell's tab bar: the platform's own, through react-native-screens' `Tabs`. That is iOS's tab bar, Liquid Glass from iOS 26, and Android's Material 3 navigation bar. Each tab shows its icon over its name in the nav font. The tab that is on takes the action color: as the tint on iOS, and as the indicator behind its icon on Android.

The bar holds each tab's page. On iOS the page lies under the bar, and `useSafeAreaInsets()` inside the page counts the bar while it shows, so a page pads its foot by the bottom inset to keep its last line clear of it. From iOS 27, iOS keeps a hidden bar's height in the page's own safe area, so while the bar is hidden it hands the page the screen's insets in its place. On Android the page stops above the bar, or above the navigation bar while the bar is hidden, so its bottom inset is 0.

On Android a change to the set of tabs, such as Savings joining, mounts a new bar, so every tab's page mounts again and loses what it held, such as its scroll position or text typed in it. react-native-screens' Android bar adds its tabs' pages only as it mounts, so a tab added later would draw a blank page. iOS adds and removes tabs in place.

The icons are PNGs drawn from design-core's glyphs, because the native bars cannot draw an SVG. `pnpm tab-icons` draws them again, and a test fails when design-core changes a glyph they were drawn from.
