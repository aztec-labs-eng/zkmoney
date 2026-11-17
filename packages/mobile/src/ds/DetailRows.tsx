import { isValidElement, type ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { HashLink, type HashLinkProps } from "./HashLink"
import { Text } from "./Text"
import { color, radius, space } from "./tokens"

/**
 * A label and its value. A node value, such as a status badge, brings `spoken`, the words VoiceOver
 * reads for it. `"divider"` draws a hairline between groups of rows.
 */
export type DetailRow =
  | readonly [label: string, value: string]
  | { label: string; value: ReactNode; spoken: string }
  | "divider"

/** The bordered card of label and value rows a review or a transaction's detail shows. */
export function DetailRows({ rows }: { rows: readonly DetailRow[] }) {
  return (
    <View style={styles.details}>
      {rows.map((row, i) => {
        if (row === "divider") return <View key={`divider-${i}`} style={styles.divider} />
        const { label, value, spoken } =
          "label" in row ? row : { label: row[0], value: row[1], spoken: row[1] }
        const link =
          isValidElement<HashLinkProps>(value) && value.type === HashLink
            ? value.props.onPress
            : undefined
        return (
          <View
            key={label}
            style={styles.row}
            accessible
            accessibilityLabel={`${label}, ${spoken}`}
            accessibilityRole={link && "link"}
            onAccessibilityTap={link}
          >
            <Text tone="secondary">{label}</Text>
            {typeof value === "string" ? (
              <Text variant="bodyMed" tone="white" align="right" style={styles.value}>
                {value}
              </Text>
            ) : (
              <View style={styles.node}>{value}</View>
            )}
          </View>
        )
      })}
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
  node: { flexShrink: 1, alignSelf: "center" },
  divider: { height: 1, marginVertical: -space[4], backgroundColor: color.divider },
})
