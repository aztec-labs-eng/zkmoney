import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect"
import { View, type ColorValue, type ViewProps } from "react-native"

/** Whether the phone draws Liquid Glass: iOS 26 and later. */
export const liquidGlass = isLiquidGlassAvailable()

export interface GlassProps extends ViewProps {
  /** Its color where the phone has no Liquid Glass: Android, and iOS before 26. */
  fill: ColorValue
  /** The glass answers a touch, as a button's does. */
  interactive?: boolean
}

/**
 * A surface of the platform's Liquid Glass from iOS 26, which lets what lies under it show through.
 * Elsewhere it is a plain surface in `fill`. Its `style` gives it its shape, such as a `borderRadius`.
 */
export function Glass({ fill, interactive, style, ...view }: GlassProps) {
  return liquidGlass ? (
    <GlassView glassEffectStyle="regular" isInteractive={interactive} style={style} {...view} />
  ) : (
    <View style={[{ backgroundColor: fill }, style]} {...view} />
  )
}
