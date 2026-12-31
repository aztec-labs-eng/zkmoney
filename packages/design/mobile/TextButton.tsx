import { Pressable } from "react-native"
import { CountBadge } from "./CountBadge"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * A small capsule that acts, such as Max beside an amount. `icon` follows the label, `lead` goes
 * before it, and `count` ends it with how many apply, such as the filters on a list. `brand` sits on
 * the action gradient at a row button's size, such as a row's own Pay. `link` is its words alone,
 * in the link color.
 */
export function TextButton({
  label,
  icon,
  lead,
  count,
  expanded,
  tone = "control",
  disabled,
  accessibilityLabel,
  onPress,
}: {
  label: string
  icon?: IconName
  lead?: IconName
  count?: number
  /** Whether the list or menu this button toggles is open, for VoiceOver. */
  expanded?: boolean
  tone?: "control" | "brand" | "link"
  disabled?: boolean
  /** What VoiceOver reads in place of `label`, such as the name of what an Edit changes. */
  accessibilityLabel?: string
  onPress(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const brand = tone === "brand"
  const link = tone === "link"
  const ink = brand ? color.white : link ? color.link : color.textPrimary
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ ...(expanded !== undefined && { expanded }), disabled: !!disabled }}
      hitSlop={{ top: space[10], bottom: space[10], left: space[8], right: space[8] }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        brand && styles.brand,
        link && styles.link,
        disabled && styles.off,
        pressed && !disabled && pressable.pressed,
      ]}
    >
      {lead && <Icon name={lead} size={16} color={ink} />}
      <Text variant={brand ? "bodyBold" : "captionBold"} style={{ color: ink }}>
        {label}
      </Text>
      {icon && <Icon name={icon} size={14} color={ink} />}
      {!!count && <CountBadge count={count} />}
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
  link: { paddingHorizontal: 0, backgroundColor: "transparent" },
  off: { opacity: opacity.off },
}))
