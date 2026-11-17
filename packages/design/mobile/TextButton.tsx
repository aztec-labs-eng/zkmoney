import { Pressable, StyleSheet } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { space } from "./tokens"

/** A word that acts, such as MAX inside an amount field. */
export function TextButton({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => pressed && pressable.pressed}
    >
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({ label: { letterSpacing: 0.56 } })
