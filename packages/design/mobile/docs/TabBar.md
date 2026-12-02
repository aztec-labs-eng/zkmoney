---
category: Navigation
---
The phone shell's tab bar: the platform's own, through react-native-screens' `Tabs`. That is iOS's tab bar, Liquid Glass from iOS 26, and Android's Material 3 navigation bar. Each tab shows its icon over its name in the nav font. The tab that is on takes the action color: as the tint on iOS, and as the indicator behind its icon on Android. From iOS 26 the iOS bar takes no color of its own, so its Liquid Glass shows; earlier iOS gives it the tile's color, as Android does.

The bar holds each tab's page. On iOS the page lies under the bar; on Android the bar sits below the page. On both, `useSafeAreaInsets()` inside a page counts the bar, so a page pads its foot by the bottom inset to keep its last line clear of it.

The icons are PNGs drawn from design-core's glyphs, because the native bars cannot draw an SVG. `pnpm tab-icons` draws them again, and a test fails when design-core changes a glyph they were drawn from.
