import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, gradient, radius, space } from "./tokens"

/** A filter of the Activity page: the one that is on sits on the action gradient. */
export function Chip({
  label,
  active,
  onPress,
}: {
  label: string
  active: boolean
  onPress(): void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, active && styles.on, pressed && pressable.pressed]}
    >
      <Text variant="chip" tone={active ? "white" : "secondary"}>
        {label}
      </Text>
    </Pressable>
  )
}

/** The chips' row, which wraps onto a second line when they run out of room. */
export function ChipRow({ children }: { children: ReactNode }) {
  return <View style={styles.row}>{children}</View>
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[8] },
  chip: {
    paddingVertical: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
  on: { backgroundColor: color.action, backgroundImage: gradient.brand },
})
