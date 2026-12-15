import type { EdgeInsets } from "react-native-safe-area-context"

/**
 * The insets a tab's page on iOS hands its content. While the bar shows, each edge takes the larger
 * of the screen's inset and its tab's, whose bottom counts the bar. A tab's provider that React
 * Native reuses, as after a log-out, can report 0 on every edge for a few frames before its page is
 * in place, and the screen's insets hold the page still through them. While the bar is hidden the
 * page takes the screen's insets, since from iOS 27 a hidden bar keeps its height in the tab's.
 */
export function pageInsets(screen: EdgeInsets, tab: EdgeInsets, hidden: boolean): EdgeInsets {
  if (hidden) return screen
  return {
    top: Math.max(screen.top, tab.top),
    right: Math.max(screen.right, tab.right),
    bottom: Math.max(screen.bottom, tab.bottom),
    left: Math.max(screen.left, tab.left),
  }
}
