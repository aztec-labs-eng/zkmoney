import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Announced } from "./Announced"
import { Icon } from "./Icon"
import { Qr } from "./Qr"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface QrCardProps {
  /** What a scanner gets. Without one, the card keeps the code's place empty. */
  value?: string
  /** A spinner in the tile's place, while the code is about to change. */
  busy?: boolean
  /** The code no longer works: it dims, and the title says so in red and to VoiceOver. */
  failed?: boolean
  /** What VoiceOver calls the code. */
  label: string
  title: string
  lead: string
  /** Under the lead, such as Full screen. */
  action?: ReactNode
  /** The card's foot, under a hairline. */
  footer?: ReactNode
}

/** A code on its white tile, with what to do with it under it. */
export function QrCard({ value, busy, failed, label, title, lead, action, footer }: QrCardProps) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <View style={[styles.tile, failed && styles.failed]}>
          {value ? (
            <Qr value={value} size={QR} busy={busy} label={label} />
          ) : (
            <View
              style={styles.empty}
              accessibilityLabel={busy ? label : undefined}
              accessibilityState={busy ? { busy: true } : undefined}
            >
              {busy && <GradientSpinner size={size.cardSpinner} />}
            </View>
          )}
        </View>
        <View style={styles.text}>
          <View style={styles.title}>
            {failed && <Icon name="alert" size={16} color={color.bad} />}
            {failed ? (
              <Announced variant="heading" tone="bad" align="center">
                {title}
              </Announced>
            ) : (
              <Text variant="heading" align="center">
                {title}
              </Text>
            )}
          </View>
          <Text tone="secondary" align="center">
            {lead}
          </Text>
          {action && <View style={styles.action}>{action}</View>}
        </View>
      </View>
      {footer && <View style={styles.footer}>{footer}</View>}
    </View>
  )
}

/** The code inside its tile's margin. */
const QR = size.qr - 2 * space[8]

const useStyles = themedStyles(({ color }) => ({
  card: { gap: 14, padding: space[16], borderRadius: radius[16], backgroundColor: color.tile },
  top: { alignItems: "center", gap: space[16] },
  tile: { padding: space[8], borderRadius: radius[12], backgroundColor: color.white },
  failed: { opacity: opacity.off },
  empty: { width: QR, height: QR, alignItems: "center", justifyContent: "center" },
  text: { alignSelf: "stretch", alignItems: "center", gap: space[6] },
  title: { flexDirection: "row", alignItems: "center", gap: space[8] },
  action: { paddingTop: space[4] },
  footer: {
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.divider,
  },
}))
