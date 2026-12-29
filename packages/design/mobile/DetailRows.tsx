import { isValidElement, type ReactNode } from "react"
import { View } from "react-native"
import { HashLink, type HashLinkProps } from "./HashLink"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles } from "./theme"

/** A node value, such as a status badge, brings `spoken`, the words VoiceOver reads for it. */
export type DetailRowProps =
  | { label: string; value: string }
  | { label: string; value: ReactNode; spoken: string }

/** A row of `DetailRows`, as `[label, value]` for words. `"divider"` draws a hairline between groups of rows. */
export type DetailItem = readonly [label: string, value: string] | DetailRowProps | "divider"

/** A label and its value: the web design system's `ConfirmationSheetDetailRow`. */
export function DetailRow(row: DetailRowProps) {
  const styles = useStyles()
  const { label, value } = row
  const spoken = "spoken" in row ? row.spoken : row.value
  const link =
    isValidElement<HashLinkProps>(value) && value.type === HashLink
      ? value.props.onPress
      : undefined
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${label}, ${spoken}`}
      accessibilityRole={link && "link"}
      onAccessibilityTap={link}
    >
      <Text tone="secondary">{label}</Text>
      {typeof value === "string" ? (
        <Text variant="bodyMed" align="right" style={styles.value}>
          {value}
        </Text>
      ) : (
        <View style={styles.node} {...(link ? {} : UNSPOKEN)}>
          {value}
        </View>
      )}
    </View>
  )
}

/** Keeps TalkBack from stopping on a value the row already speaks. A link stays reachable. */
const UNSPOKEN = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const

/** The tile of label and value rows a review or a transaction's detail shows. */
export function DetailRows({ rows }: { rows: readonly DetailItem[] }) {
  const styles = useStyles()
  return (
    <View style={styles.details}>
      {rows.map((row, i) =>
        row === "divider" ? (
          <View key={`divider-${i}`} style={styles.divider} />
        ) : "label" in row ? (
          <DetailRow key={row.label} {...row} />
        ) : (
          <DetailRow key={row[0]} label={row[0]} value={row[1]} />
        ),
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  details: {
    gap: space[16],
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  row: { flexDirection: "row", justifyContent: "space-between", gap: space[24] },
  value: { flexShrink: 1 },
  node: { flexShrink: 1, alignSelf: "center" },
  divider: { height: 1, marginVertical: -space[4], backgroundColor: color.divider },
}))
