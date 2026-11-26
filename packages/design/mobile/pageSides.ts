/** A page's padding from the left and right sides of the window it draws in. */
export interface PageSides {
  left: number
  right: number
}

/**
 * Where a page's content stands in a window `width` wide: `side` inside the safe area's left and
 * right insets, such as iPhone Duo's rail of status items and tabs, and in a column centered between
 * them that runs no wider than `column`. On a phone the column fills the safe area, so only `side`
 * shows.
 */
export function pageSides(
  width: number,
  insets: { left: number; right: number },
  { side, column }: { side: number; column: number },
): PageSides {
  const spare = Math.max(0, (width - insets.left - insets.right - 2 * side - column) / 2)
  return { left: insets.left + side + spare, right: insets.right + side + spare }
}
