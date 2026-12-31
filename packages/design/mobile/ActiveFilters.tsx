import { Pressable, View } from "react-native"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { TextButton } from "./TextButton"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ActiveFiltersProps {
  /** The labels of the filters that are on, each shown once. */
  labels: readonly string[]
  onRemove(index: number): void
  /** What VoiceOver reads on a filter, such as "Remove Savings". */
  removeLabel(label: string): string
  clearLabel: string
  onClear(): void
}

/** The filters on a list, each removed by a press, then a button that clears them all. */
export function ActiveFilters({
  labels,
  onRemove,
  removeLabel,
  clearLabel,
  onClear,
}: ActiveFiltersProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={styles.row}>
      {labels.map((label, index) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          accessibilityLabel={removeLabel(label)}
          hitSlop={{ top: space[4], bottom: space[4] }}
          onPress={() => onRemove(index)}
          style={({ pressed }) => [styles.filter, pressed && pressable.pressed]}
        >
          <Text variant="chip">{label}</Text>
          <Icon name="close" size={size.clearIcon} color={color.textSecondary} />
        </Pressable>
      ))}
      <TextButton tone="link" label={clearLabel} onPress={onClear} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[8] },
  filter: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
    paddingVertical: space[8],
    paddingLeft: space[12],
    paddingRight: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
}))
