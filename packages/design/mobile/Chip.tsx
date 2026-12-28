import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles } from "./theme"

/**
 * A choice in a row of capsules, such as a filter of the Activity page or an amount of ETH for
 * network fees: the one that is on sits on the action gradient.
 */
export function Chip({
  label,
  active,
  onPress,
}: {
  label: string
  active: boolean
  onPress(): void
}) {
  const styles = useStyles()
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
  const styles = useStyles()
  return <View style={styles.row}>{children}</View>
}

const useStyles = themedStyles(({ color, gradient }) => ({
  row: { flexDirection: "row", flexWrap: "wrap", gap: space[8] },
  chip: {
    paddingVertical: space[8],
    paddingHorizontal: space[16],
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
  on: { backgroundColor: color.action, backgroundImage: gradient.brand },
}))
