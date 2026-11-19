import { Pressable, StyleSheet } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { color, radius, space } from "./tokens"

/** A dashed row that offers to explain something: a question and its action. */
export function HintRow({
  label,
  action,
  onPress,
}: {
  label: string
  action: string
  onPress(): void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
    >
      <Text variant="captionMed" tone="secondary">
        {label}
      </Text>
      <Text variant="captionBold" style={styles.action}>
        {action}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[8],
    paddingVertical: space[8],
    paddingLeft: space[16],
    paddingRight: space[8],
    borderRadius: radius[12],
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.hintRim,
  },
  action: {
    paddingVertical: space[4],
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.control,
  },
})
