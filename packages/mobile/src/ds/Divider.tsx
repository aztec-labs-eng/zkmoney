import { StyleSheet, View } from "react-native"
import { Text } from "./Text"
import { color, space } from "./tokens"

/** A hairline across its container, or two rules either side of a word such as "or". */
export function Divider({ label }: { label?: string }) {
  if (!label) return <View style={styles.hairline} />
  return (
    <View style={styles.labeled}>
      <View style={styles.rule} />
      <Text variant="bodyMed" tone="secondary">
        {label}
      </Text>
      <View style={styles.rule} />
    </View>
  )
}

const styles = StyleSheet.create({
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  labeled: { flexDirection: "row", alignItems: "center", gap: space[24] },
  rule: { flex: 1, height: 1, backgroundColor: color.divider },
})
