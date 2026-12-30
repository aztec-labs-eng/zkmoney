import { Pressable, View } from "react-native"
import { Avatar } from "./Avatar"
import { CoinIcon } from "./CoinIcon"
import { CornerBadge, type CornerState } from "./Disc"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ActivityRowAction {
  title: string
  onPress(): void
  /** `neutral` (the default) is the quiet capsule; `gradient` the action one. */
  tone?: "neutral" | "gradient"
  icon?: IconName
  disabled?: boolean
}

/** A figure's color: `in` a credit, `out` the text's, `muted` while it runs, `failed` struck out. */
export type ActivityTone = "in" | "out" | "muted" | "failed"

export interface ActivityRowProps {
  /** The other side, such as "@ada", "USDS vault" or "Ethereum". */
  counterparty: string
  /** Such as "12:24"; empty for a row that says what it is doing instead. */
  timestamp: string
  /** Leads the line under the name, before the time, such as "Moved from Wallet". */
  detail?: string
  amount: string
  tone?: ActivityTone
  /** The tile's glyph. */
  icon: IconName
  /** The symbol of the coin that fills the tile in the glyph's place, such as a vault's. */
  coin?: string
  /** Whose initial fills the tile in the glyph's place, such as the contact a request is from. */
  person?: string
  /** The mark on the tile's corner, and what it says to a screen reader. */
  badge?: { state: CornerState; label: string }
  /** Buttons under the row, such as Share. */
  actions?: readonly ActivityRowAction[]
  /** Makes the top of the row a button; the actions stay their own. */
  onPress?(): void
  accessibilityLabel?: string
}

/** A transaction's row in a `RowGroup`: its tile, the other side over what happened and when, and the amount. */
export function ActivityRow({
  counterparty,
  timestamp,
  detail,
  amount,
  tone = "out",
  icon,
  coin,
  person,
  badge,
  actions = [],
  onPress,
  accessibilityLabel,
}: ActivityRowProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const top = (
    <>
      <View>
        {coin ? (
          <CoinIcon symbol={coin} size={size.rowMark} />
        ) : person ? (
          <Avatar name={person} size={size.rowMark} />
        ) : (
          <View style={styles.mark}>
            <Icon name={icon} size={size.rowGlyph} color={color.textPrimary} />
          </View>
        )}
        {badge && <CornerBadge {...badge} size={size.rowBadge} ring="tile" />}
      </View>
      <View style={styles.who}>
        <Text variant="label" numberOfLines={1}>
          {counterparty}
        </Text>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {[detail, timestamp].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <Text variant="label" style={styles[tone]}>
        {amount}
      </Text>
    </>
  )
  return (
    <View style={styles.row}>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          onPress={onPress}
          style={({ pressed }) => [styles.top, pressed && pressable.pressed]}
        >
          {top}
        </Pressable>
      ) : (
        <View style={styles.top} accessible accessibilityLabel={accessibilityLabel}>
          {top}
        </View>
      )}
      {actions.length > 0 && (
        <View style={styles.actions}>
          {actions.map((action) => {
            const { title: label, tone: fill = "neutral", icon: glyph, disabled } = action
            const ink = fill === "gradient" ? color.white : color.textPrimary
            return (
              <Pressable
                key={label}
                accessibilityRole="button"
                accessibilityState={{ disabled: !!disabled }}
                disabled={disabled}
                onPress={action.onPress}
                style={({ pressed }) => [
                  styles.action,
                  styles[fill],
                  disabled && styles.off,
                  pressed && pressable.pressed,
                ]}
              >
                {glyph && <Icon name={glyph} size={size.rowActionIcon} color={ink} />}
                <Text variant="bodyMed" numberOfLines={1} style={{ color: ink }}>
                  {label}
                </Text>
              </Pressable>
            )
          })}
        </View>
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  row: { gap: space[12], paddingVertical: space[12], paddingHorizontal: space[16] },
  top: { flexDirection: "row", alignItems: "center", gap: space[16] },
  mark: {
    width: size.rowMark,
    height: size.rowMark,
    borderRadius: radius.full,
    backgroundColor: color.control,
    alignItems: "center",
    justifyContent: "center",
  },
  who: { flex: 1, gap: space[4] },
  in: { color: color.good },
  out: { color: color.textPrimary },
  muted: { color: color.textSecondary },
  failed: { color: color.textSecondary, textDecorationLine: "line-through" },
  actions: { flexDirection: "row", gap: space[12] },
  action: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[8],
    height: size.rowAction,
    borderRadius: radius.full,
  },
  neutral: { backgroundColor: color.control },
  gradient: { backgroundColor: color.action, backgroundImage: gradient.brand },
  off: { opacity: opacity.off },
}))
