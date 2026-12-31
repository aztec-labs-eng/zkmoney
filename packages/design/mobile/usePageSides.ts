import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context"
import { pageSides, type PageSides } from "./pageSides"
import { layout } from "./tokens"

/**
 * The page sides of the safe area this component draws in: `layout.pageSide` inside its left and
 * right insets, in a column at most `layout.column` wide. A page's content and the top bar over it
 * both stand there.
 */
export function usePageSides(): PageSides {
  const { width } = useSafeAreaFrame()
  return pageSides(width, useSafeAreaInsets(), { side: layout.pageSide, column: layout.column })
}
