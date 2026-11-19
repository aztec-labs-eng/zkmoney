import { Pressable, StyleSheet } from "react-native"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { space } from "./tokens"
import { usePalette } from "./theme"

/** Words and a chevron that open the rest of a list, such as View all over Home's activity. */
export function MoreButton({ label, onPress }: { label: string; onPress(): void }) {
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => [styles.more, pressed && pressable.pressed]}
    >
      <Text variant="bodyMed">{label}</Text>
      <Icon name="chevron-right" size={16} color={color.textPrimary} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  more: { flexDirection: "row", alignItems: "center", gap: space[4] },
})
