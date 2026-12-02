---
category: Navigation
---
Pins a pushed page's head over the page from iOS 26, as a navigation bar is. It wraps the page's scroll view, and `scrollView` is that scroll view's ref. The `ScreenHeader` inside the page then stands over the scroll view's top edge, at `layout.topBarInset` below the safe area and at the page's sides (`usePageSides`), with a glass back or close button. The page's content blurs and fades as it scrolls under the head, in UIKit's scroll edge effect, as under the top bar, so the head stays in reach on a long page. The page's first line starts `layout.pinnedHeadInset` below the safe area's top, where it stood under the head before.

Where the phone has no Liquid Glass, Android and iOS before 26, nothing changes: the head stays at the top of the page's flow, its button keeps the tile's fill, and it scrolls away with the page. A page with no `ScreenHeader` inside shows nothing more. The Shell's pushed pages and the scanner use it.
