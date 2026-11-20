import { ActivityIndicator, Pressable } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface MenuItemProps {
  icon: IconName
  label: string
  /** The page on screen. */
  active?: boolean
  /** A spinner in the icon's place while the item's action runs. */
  busy?: boolean
  disabled?: boolean
  onPress(): void
}

/** A row of the menu: a page to go to, or an action such as log out. */
export function MenuItem({ icon, label, active, busy, disabled, onPress }: MenuItemProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const tint = active ? color.textPrimary : color.textSecondary
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, busy, disabled }}
      disabled={busy || disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.item,
        active && styles.active,
        disabled && styles.off,
        pressed && pressable.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={tint} style={styles.icon} />
      ) : (
        <Icon name={icon} size={16} color={tint} />
      )}
      <Text variant="nav" tone={active ? "primary" : "secondary"}>
        {label}
      </Text>
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[12],
    padding: space[12],
    borderRadius: radius[12],
  },
  active: { backgroundColor: color.control },
  off: { opacity: opacity.off },
  icon: { width: 16, height: 16 },
}))
