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
  /** A contact page's 32-point size, for the actions beside its name. */
  small?: boolean
  disabled?: boolean
  onPress(): void
}

/** A round glass button with an icon: the web's `GlassCircleButton`, and the top bar's icon button. */
export function RoundButton({
  icon,
  label,
  iconSize = 16,
  big,
  small,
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
        big && styles.big,
        small && styles.small,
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
    width: size.glassCircle,
    height: size.glassCircle,
    borderRadius: radius.full,
    backgroundColor: color.glass,
    alignItems: "center",
    justifyContent: "center",
  },
  big: {
    width: size.iconButton,
    height: size.iconButton,
    borderWidth: 1,
    borderColor: color.glassRim,
  },
  small: { width: size.chatAction, height: size.chatAction },
  off: { opacity: opacity.off },
})
