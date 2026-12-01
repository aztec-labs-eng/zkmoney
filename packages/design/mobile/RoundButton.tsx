import { Pressable, View } from "react-native"
import { GlassButton, liquidGlass } from "./glass"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface RoundButtonProps {
  icon: IconName
  label: string
  iconSize?: number
  /** The top bar's 40-point square. */
  big?: boolean
  /** The diameter, in place of the 44 points or `big`'s 40. */
  size?: number
  /** `brand` sits on the action gradient, as the menu's button does. */
  tone?: "tile" | "brand"
  disabled?: boolean
  /** Something new waits behind it, such as an unread notification: a dot on its corner. */
  dot?: boolean
  /**
   * Liquid Glass that answers the touch, as the top bar's buttons are: from iOS 26 the glass takes the place of the
   * tile's fill, with `big`'s corners or as a circle. Earlier iOS and Android keep the fill.
   */
  glass?: boolean
  /** Without it, the face of a button that wraps it, such as a `Menu`'s. */
  onPress?(): void
}

/** A round tile with an icon, such as a page's back; `big` is the top bar's square one. */
export function RoundButton({
  icon,
  label,
  iconSize = 20,
  big,
  size: diameter = big ? size.iconButton : size.glassCircle,
  tone = "tile",
  disabled,
  dot,
  glass,
  onPress,
}: RoundButtonProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const face = [
    styles.round,
    { width: diameter, height: diameter },
    big && styles.square,
    tone === "brand" && styles.brand,
    disabled && styles.off,
  ]
  const content = (
    <>
      <Icon
        name={icon}
        size={iconSize}
        color={tone === "brand" ? color.white : color.textPrimary}
      />
      {dot && <View style={styles.dot} />}
    </>
  )
  if (glass && liquidGlass)
    return (
      <GlassButton
        label={label}
        disabled={disabled}
        cornerRadius={big ? radius[12] : undefined}
        onPress={onPress}
      >
        <View style={[face, styles.onGlass]}>{content}</View>
      </GlassButton>
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={big ? 0 : space[4]}
      onPress={onPress}
      style={({ pressed }) => [face, pressed && pressable.pressed]}
    >
      {content}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  round: {
    borderRadius: radius.full,
    backgroundColor: color.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  square: { borderRadius: radius[12] },
  brand: { backgroundColor: color.action, backgroundImage: gradient.brand },
  onGlass: { backgroundColor: "transparent" },
  off: { opacity: opacity.off },
  dot: {
    position: "absolute",
    top: space[4],
    right: space[4],
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.good,
  },
}))
