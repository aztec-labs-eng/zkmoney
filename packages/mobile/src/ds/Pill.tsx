import { StyleSheet } from "react-native"
import { Text } from "./Text"
import { radius, color, space, type } from "./tokens"

/** A small capsule label, such as the currency beside an amount. */
export function Pill({ label }: { label: string }) {
  return (
    <Text variant="field" tone="secondary" style={styles.pill}>
      {label}
    </Text>
  )
}

const styles = StyleSheet.create({
  pill: {
    fontFamily: type.bodyBold.fontFamily,
    paddingHorizontal: 10,
    paddingVertical: space[4],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.chip,
  },
})
