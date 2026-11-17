import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native"
import { Text, type TextTone, type TextVariant } from "./Text"

/** Wordings that wait on a read, and which one to show: none while `shown` is undefined. */
export interface Variants {
  variants: readonly string[]
  shown?: number
}

export interface StableTextProps extends Variants {
  variant?: TextVariant
  tone?: TextTone
  align?: "left" | "center" | "right"
  /** For the box's layout, such as a width. */
  style?: StyleProp<ViewStyle>
}

/**
 * Text whose wording waits on a read: every variant takes the same place, so the box keeps the
 * tallest one's height, and only `shown` is visible.
 */
export function StableText({ variants, shown, style, ...text }: StableTextProps) {
  return (
    <View style={[styles.cell, style]}>
      {variants.map((words, i) => (
        <Text
          key={i}
          {...text}
          style={[styles.layer, i !== shown && styles.hidden]}
          accessibilityElementsHidden={i !== shown}
          importantForAccessibility={i === shown ? "auto" : "no-hide-descendants"}
        >
          {words}
        </Text>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  // Each layer spans the row and gives its width back, so they overlap and the row takes the
  // tallest one's height.
  cell: { flexDirection: "row" },
  layer: { width: "100%", marginRight: "-100%" },
  hidden: { opacity: 0 },
})
