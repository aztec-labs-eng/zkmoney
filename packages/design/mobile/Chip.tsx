import type { ReactNode } from "react"
import { Pressable, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, space } from "./tokens"
import { themedStyles } from "./theme"

/**
 * A filter of the Activity page, or one of a few amounts: the one that is on sits on the action
 * gradient, and a `disabled` one dims and takes no tap.
 */
export function Chip({
  label,
  active,
  disabled,
  onPress,
}: {
  label: string
  active: boolean
  disabled?: boolean
  onPress(): void
}) {
  const styles = useStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.chip,
        active && styles.on,
        disabled && styles.off,
        pressed && pressable.pressed,
      ]}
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
  off: { opacity: opacity.off },
}))
