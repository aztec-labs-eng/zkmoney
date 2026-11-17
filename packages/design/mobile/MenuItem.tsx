import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, opacity, radius, size, space } from "./tokens"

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

/** A row of the phone menu: a page to go to, or an action such as log out. */
export function MenuItem({ icon, label, active, busy, disabled, onPress }: MenuItemProps) {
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
      <View style={styles.icon}>
        {busy ? <ActivityIndicator color={tint} /> : <Icon name={icon} size={24} color={tint} />}
      </View>
      <Text variant="nav" tone={active ? "primary" : "secondary"}>
        {label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    minHeight: size.row,
    paddingHorizontal: space[16],
    borderRadius: radius[12],
  },
  active: { backgroundColor: color.group },
  off: { opacity: opacity.off },
  icon: { width: 24, alignItems: "center" },
})
