import { Pressable } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** A small capsule that acts, such as Max beside an amount. `icon` follows the label. */
export function TextButton({
  label,
  icon,
  expanded,
  onPress,
}: {
  label: string
  icon?: IconName
  /** Whether the list or menu this button toggles is open, for VoiceOver. */
  expanded?: boolean
  onPress(): void
}) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      hitSlop={space[8]}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && pressable.pressed]}
    >
      <Text variant="captionBold">{label}</Text>
      {icon && <Icon name={icon} size={14} color={color.textPrimary} />}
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
