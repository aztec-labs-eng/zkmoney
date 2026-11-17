import { Pressable } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { space } from "./tokens"

/** A word that opens the rest of a list, such as View all over Home's transactions. */
export function MoreButton({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => pressed && pressable.pressed}
    >
      <Text variant="bodyMed">{label}</Text>
    </Pressable>
  )
}
