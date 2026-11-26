import { View } from "react-native"
import { Qr } from "./Qr"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface QrCardProps {
  /** What a scanner gets. Without one, the card keeps the code's place empty. */
  value?: string
  /** A spinner in the tile's place, while the code is about to change. */
  busy?: boolean
  /** What VoiceOver calls the code. */
  label: string
  title: string
  lead: string
}

/** A code on its white tile, with what to do with it beside it. */
export function QrCard({ value, busy, label, title, lead }: QrCardProps) {
  const styles = useStyles()
  return (
    <View style={styles.card}>
      <View style={styles.tile}>
        {value ? (
          <Qr value={value} size={QR} busy={busy} label={label} />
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

/** The code inside its tile's margin. */
const QR = size.qr - 2 * space[8]

const useStyles = themedStyles(({ color }) => ({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  tile: { padding: space[8], borderRadius: radius[12], backgroundColor: color.white },
  empty: { width: QR, height: QR },
  text: { flex: 1, gap: space[8] },
}))
