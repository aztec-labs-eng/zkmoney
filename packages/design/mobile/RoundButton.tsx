import { Pressable, StyleSheet } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { color, opacity, radius, size, space } from "./tokens"

export interface RoundButtonProps {
  icon: IconName
  label: string
  iconSize?: number
  /** The top bar's 50-point size, ringed. */
  big?: boolean
  /** The diameter, in place of the 40 points or `big`'s 50. */
  size?: number
  disabled?: boolean
  onPress(): void
}

/** A round glass button with an icon: the web's `GlassCircleButton`, and the top bar's icon button. */
export function RoundButton({
  icon,
  label,
  iconSize = 16,
  big,
  size: diameter = big ? size.iconButton : size.glassCircle,
  disabled,
  onPress,
}: RoundButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={big ? 0 : space[4]}
      onPress={onPress}
      style={({ pressed }) => [
        styles.round,
        { width: diameter, height: diameter },
        big && styles.ring,
        disabled && styles.off,
        pressed && pressable.pressed,
      ]}
    >
      <Icon name={icon} size={iconSize} color={color.white} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  round: {
    borderRadius: radius.full,
    backgroundColor: color.glass,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: { borderWidth: 1, borderColor: color.glassRim },
  off: { opacity: opacity.off },
})
