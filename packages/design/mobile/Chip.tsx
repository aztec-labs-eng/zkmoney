import type { ReactNode } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, font, gradient, radius, shadow, space, type } from "./tokens"

/** A filter of the Activity page: the one that is on sits on the brand gradient. */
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
      <Text variant="chip" tone={active ? "primary" : "secondary"} style={active && styles.bold}>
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
    paddingVertical: space[10],
    paddingHorizontal: space[32],
    borderRadius: radius.full,
    backgroundColor: color.glass,
    boxShadow: shadow.chip,
  },
  on: { backgroundImage: gradient.brand },
  bold: { fontFamily: font.bold },
})
