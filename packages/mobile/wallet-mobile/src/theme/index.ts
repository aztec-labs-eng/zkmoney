/**
 * Central theme export
 * Import from here to get all theme values
 */

export * from "./colors"
export * from "./spacing"
export * from "./typography"
export * from "./shadows"

import { colors, getThemeColors } from "./colors"
import { spacing, layout } from "./spacing"
import { fontSize, fontWeight, lineHeight, textStyles } from "./typography"
import { shadows } from "./shadows"

/**
 * Complete theme object
 */
export const theme = {
  colors,
  spacing,
  layout,
  fontSize,
  fontWeight,
  lineHeight,
  textStyles,
  shadows,
}

export { getThemeColors }

export default theme
