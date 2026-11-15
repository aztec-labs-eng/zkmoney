import { StyleSheet, View } from "react-native"
import { Text } from "./Text"
import { color, radius, space } from "./tokens"

/** The bordered card of label and value rows a review shows. */
export function DetailRows({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <View style={styles.details}>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.row} accessible accessibilityLabel={`${label}, ${value}`}>
          <Text tone="secondary">{label}</Text>
          <Text variant="bodyMed" tone="white" align="right" style={styles.value}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  details: {
    gap: 22,
    padding: space[16],
    borderRadius: radius[12],
    borderWidth: 1,
    borderColor: color.fieldRim,
    backgroundColor: color.field,
  },
  row: { flexDirection: "row", justifyContent: "space-between", gap: space[24] },
  value: { flexShrink: 1 },
})
