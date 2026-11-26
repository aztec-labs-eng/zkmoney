import { Pressable } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles } from "./theme"

/** A small capsule that acts, such as Max beside an amount. */
export function TextButton({ label, onPress }: { label: string; onPress(): void }) {
  const styles = useStyles()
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

const useStyles = themedStyles(({ color }) => ({
  chip: {
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
}))
