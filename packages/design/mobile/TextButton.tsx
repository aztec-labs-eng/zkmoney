import { Pressable, StyleSheet } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, radius, space } from "./tokens"

/** A small capsule that acts, such as Max beside an amount. */
export function TextButton({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && pressable.pressed]}
    >
      <Text variant="captionBold">{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  chip: {
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
})
