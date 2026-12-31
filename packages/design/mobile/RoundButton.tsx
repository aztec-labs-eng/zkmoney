import { Pressable, View } from "react-native"
import { Glass, liquidGlass } from "./Glass"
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
  /** `brand` sits on the action gradient, as the menu's button does; `control` stands out on a tile. */
  tone?: "tile" | "control" | "brand"
  disabled?: boolean
  /** A dot on its corner, as for an unread notification or filters that are on. */
  dot?: boolean
  /**
   * The tile is a `Glass` that answers the touch, as the top bar's buttons are: Liquid Glass in the tile's shape
   * from iOS 26, and the tile's fill on earlier iOS and Android.
   */
  glass?: boolean
  /**
   * It sits on Liquid Glass, as a glass `Menu`'s face does: from iOS 26 the tile leaves its fill to the glass.
   * Earlier iOS and Android keep the fill.
   */
  onGlass?: boolean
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
  onGlass,
  onPress,
}: RoundButtonProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const shape = [styles.round, { width: diameter, height: diameter }, big && styles.square]
  const glyph = (
    <Icon name={icon} size={iconSize} color={tone === "brand" ? color.white : color.textPrimary} />
  )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={big ? 0 : space[4]}
      onPress={onPress}
      style={({ pressed }) =>
        glass
          ? pressed && !liquidGlass && pressable.pressed
          : [
              shape,
              !(onGlass && liquidGlass) && styles.tile,
              tone === "control" && styles.control,
              tone === "brand" && styles.brand,
              disabled && styles.off,
              pressed && pressable.pressed,
            ]
      }
    >
      {glass ? (
        <Glass fill={color.tile} interactive style={shape}>
          <View style={disabled && styles.off}>{glyph}</View>
          {dot && <View style={[styles.dot, big && styles.squareDot]} />}
        </Glass>
      ) : (
        <>
          {glyph}
          {dot && <View style={[styles.dot, big && styles.squareDot]} />}
        </>
      )}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  round: {
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  tile: { backgroundColor: color.tile },
  square: { borderRadius: radius[12] },
  control: { backgroundColor: color.control },
  brand: { backgroundColor: color.action, backgroundImage: gradient.brand },
  off: { opacity: opacity.off },
  dot: {
    position: "absolute",
    top: space[8],
    right: space[8],
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.good,
  },
  squareDot: { top: space[4], right: space[4] },
}))
