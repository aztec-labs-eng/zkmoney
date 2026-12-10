import { Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/**
 * A small capsule that acts, such as Max beside an amount. `icon` follows the label. Without
 * `onPress` it is only the capsule's face, for a `Menu` that opens from it.
 */
export function TextButton({
  label,
  icon,
  onPress,
}: {
  label: string
  icon?: IconName
  onPress?(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  const face = (
    <>
      <Text variant="captionBold">{label}</Text>
      {icon && <Icon name={icon} size={14} color={color.textPrimary} />}
    </>
  )
  if (!onPress) return <View style={styles.chip}>{face}</View>
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && pressable.pressed]}
    >
      {face}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
}))
