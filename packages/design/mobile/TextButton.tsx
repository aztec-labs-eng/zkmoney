import { Pressable } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * A small capsule that acts, such as Max beside an amount. `icon` follows the label. `brand` sits on
 * the action gradient at a row button's size, such as a row's own Pay.
 */
export function TextButton({
  label,
  icon,
  expanded,
  tone = "control",
  disabled,
  onPress,
}: {
  label: string
  icon?: IconName
  /** Whether the list or menu this button toggles is open, for VoiceOver. */
  expanded?: boolean
  tone?: "control" | "brand"
  disabled?: boolean
  onPress(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const brand = tone === "brand"
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ ...(expanded !== undefined && { expanded }), disabled: !!disabled }}
      hitSlop={space[8]}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        brand && styles.brand,
        disabled && styles.off,
        pressed && !disabled && pressable.pressed,
      ]}
    >
      <Text variant={brand ? "bodyBold" : "captionBold"} tone={brand ? "white" : "primary"}>
        {label}
      </Text>
      {icon && <Icon name={icon} size={14} color={brand ? color.white : color.textPrimary} />}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
  brand: {
    height: size.rowButton,
    paddingVertical: 0,
    paddingHorizontal: space[16],
    backgroundColor: color.action,
    backgroundImage: gradient.brand,
  },
  off: { opacity: opacity.off },
}))
