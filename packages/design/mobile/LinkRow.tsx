import { Pressable, StyleSheet, View } from "react-native"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { space } from "./tokens"

export interface LinkRowProps {
  links: { label: string; onPress(): void }[]
}

/**
 * How far a link's tap target reaches past its text. Above and below one line of micro text, it
 * makes the link at least the 44 points tall Apple asks for. Wrapped lines sit twice as far apart,
 * so the reaches of two links meet between them instead of overlapping.
 */
const REACH = { x: space[8], y: space[16] }

/** Small links side by side, such as the way in's terms and privacy policy. They wrap onto more lines when larger text no longer fits one. */
export function LinkRow({ links }: LinkRowProps) {
  return (
    <View style={styles.row}>
      {links.map(({ label, onPress }) => (
        <Pressable
          key={label}
          accessibilityRole="link"
          hitSlop={{ top: REACH.y, bottom: REACH.y, left: REACH.x, right: REACH.x }}
          onPress={onPress}
          style={({ pressed }) => pressed && pressable.pressed}
        >
          <Text variant="micro" tone="secondary">
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: space[24],
    rowGap: REACH.y * 2,
  },
})
