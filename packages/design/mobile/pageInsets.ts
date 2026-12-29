import type { EdgeInsets } from "react-native-safe-area-context"

/**
 * The insets a tab's page on iOS hands its content. While the bar shows, each edge takes the larger
 * of the screen's inset and its tab's, whose bottom counts the bar. A tab's provider that React
 * Native reuses, as after a log-out, can report 0 on every edge for a few frames, and the screen's
 * insets keep the page's top and sides in place through them. While the bar is hidden the page
 * takes the screen's insets.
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
