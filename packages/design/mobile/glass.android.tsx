import { Pressable, View } from "react-native"
import type { GlassButtonProps } from "./glass"

/** Android draws no Liquid Glass. */
export const liquidGlass = false

/** Android has no glass, so this is a plain button around `children`. */
export function GlassButton({ label, disabled, onPress, children }: GlassButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
    >
      <View importantForAccessibility="no-hide-descendants">{children}</View>
    </Pressable>
  )
}
