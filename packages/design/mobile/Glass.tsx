import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect"
import { View, type ColorValue, type StyleProp, type ViewProps, type ViewStyle } from "react-native"
import { motion } from "./tokens"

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

/**
 * A lens of Liquid Glass, which forms as it is `lifted` and melts away after. It stays mounted
 * between the two, drawing nothing, since iOS animates the glass and not the view: one that fades
 * loses its effect. It blurs what lies under it, so words go over it. Only for a phone with
 * `liquidGlass`.
 */
export function GlassLens({ lifted, style }: { lifted: boolean; style: StyleProp<ViewStyle> }) {
  return (
    <GlassView
      glassEffectStyle={{
        // The `clear` style turns solid white over a light track.
        style: lifted ? "regular" : "none",
        animate: true,
        animationDuration: motion.lensForm / 1000,
      }}
      style={style}
    />
  )
}
