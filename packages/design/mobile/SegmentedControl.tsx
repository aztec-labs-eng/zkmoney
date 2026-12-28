import { Pressable, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface SegmentedControlProps<K extends string> {
  /** Names the group to TalkBack. VoiceOver reads the segments alone. */
  label: string
  items: readonly { key: K; label: string }[]
  value: K
  onChange(key: NoInfer<K>): void
}

/**
 * One choice of a few short ones, such as an amount of ETH, on a track they share equally: the one
 * picked sits on the action gradient.
 */
export function SegmentedControl<K extends string>({
  label,
  items,
  value,
  onChange,
}: SegmentedControlProps<K>) {
  const styles = useStyles()
  return (
    <View style={styles.track} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {items.map((item) => {
        const on = item.key === value
        return (
          <Pressable
            key={item.key}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            hitSlop={{ top: space[4], bottom: space[4] }}
            onPress={() => onChange(item.key)}
            style={({ pressed }) => [styles.segment, on && styles.on, pressed && pressable.pressed]}
          >
            <Text
              variant="nav"
              tone={on ? "white" : "primary"}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
            >
              {item.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  track: {
    flexDirection: "row",
    padding: space[4],
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
  segment: {
    flex: 1,
    minHeight: size.segment,
    paddingHorizontal: space[4],
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
  },
  on: { backgroundColor: color.action, backgroundImage: gradient.brand },
}))
