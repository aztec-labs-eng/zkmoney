import { StyleSheet } from "react-native"
import { Text } from "./Text"
import { radius, color, space } from "./tokens"

/** A small capsule label, such as the currency beside an amount. */
export function Pill({ label }: { label: string }) {
  return (
    <Text variant="fineMed" style={styles.pill}>
      {label}
    </Text>
  )
}

const styles = StyleSheet.create({
  pill: {
    paddingHorizontal: space[12],
    paddingVertical: space[6],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.chip,
  },
})
