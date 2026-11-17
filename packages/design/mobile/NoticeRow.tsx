import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, opacity, radius, size, space } from "./tokens"

/** A strip that says something about the page, with the action it offers: Not in your contacts. */
export function NoticeRow({
  label,
  action,
  disabled,
  onPress,
}: {
  label: string
  action: string
  disabled?: boolean
  onPress(): void
}) {
  return (
    <View style={styles.row}>
      <Text variant="field" tone="secondary" style={styles.label}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.button,
          disabled && styles.off,
          pressed && pressable.pressed,
        ]}
      >
        <Text variant="bodyBold">{action}</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[12],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderRadius: radius[12],
    backgroundColor: color.chip,
  },
  label: { flex: 1 },
  button: {
    height: size.rowButton,
    justifyContent: "center",
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.pill,
    backgroundColor: color.pill,
  },
  off: { opacity: opacity.off },
})
