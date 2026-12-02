import { Pressable } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { radius, size, space } from "./tokens"
import { Text } from "./Text"
import { themedStyles, usePalette } from "./theme"

export interface ExampleChipProps {
  icon: IconName
  /** The words, as they would be typed. */
  label: string
  /** What VoiceOver reads after the label: what a tap does. */
  accessibilityHint?: string
  onPress(): void
}

/** Something to try, such as a command the search takes: a capsule with an icon before its words. */
export function ExampleChip({ icon, label, accessibilityHint, onPress }: ExampleChipProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      hitSlop={{ top: space[6], bottom: space[6] }}
      style={({ pressed }) => [styles.chip, pressed && pressable.pressed]}
    >
      <Icon name={icon} size={size.exampleIcon} color={color.textSecondary} />
      <Text variant="captionMed" numberOfLines={1} style={styles.label}>
        {label}
      </Text>
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  chip: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
    paddingVertical: space[8],
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
  label: { flexShrink: 1 },
}))
