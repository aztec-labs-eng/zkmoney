import { StyleSheet, View } from "react-native"
import { CountBadge } from "./CountBadge"
import { Text } from "./Text"
import { space } from "./tokens"

/** The label over a group of rows, such as a day's in Activity, and how many it has where that helps. */
export function GroupLabel({ children, count }: { children: string; count?: number }) {
  const label = (
    <Text variant="captionMed" tone="secondary" accessibilityRole="header">
      {children}
    </Text>
  )
  if (count === undefined) return label
  return (
    <View style={styles.counted}>
      {label}
      <CountBadge count={count} tone="neutral" />
    </View>
  )
}

const styles = StyleSheet.create({
  counted: { flexDirection: "row", alignItems: "center", gap: space[8] },
})
