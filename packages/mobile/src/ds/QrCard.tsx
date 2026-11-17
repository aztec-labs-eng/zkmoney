import { StyleSheet, View } from "react-native"
import { Qr } from "./Qr"
import { Text } from "./Text"
import { color, radius, size, space } from "./tokens"

export interface QrCardProps {
  /** What a scanner gets. Without one, the card keeps the code's place empty. */
  value?: string
  /** A spinner in the coin's place, while the code is about to change. */
  busy?: boolean
  /** What VoiceOver calls the code. */
  label: string
  title: string
  lead: string
}

/** A code on its white tile, with what to do with it beside it. */
export function QrCard({ value, busy, label, title, lead }: QrCardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.tile}>
        {value ? (
          <Qr value={value} size={size.qr} busy={busy} label={label} />
        ) : (
          <View style={styles.empty} />
        )}
      </View>
      <View style={styles.text}>
        <Text variant="heading">{title}</Text>
        <Text tone="secondary">{lead}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    padding: 14,
    borderRadius: radius[22],
    borderWidth: 1,
    borderColor: color.pill,
    backgroundColor: color.group,
  },
  tile: { padding: 10, borderRadius: 14, backgroundColor: color.white },
  empty: { width: size.qr, height: size.qr },
  text: { flex: 1, gap: space[8] },
})
