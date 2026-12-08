import { Pressable, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { type BadgeTone } from "./StatusBadge"
import { Text } from "./Text"
import { radius, size, space, type Palette } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface ActivityRowAction {
  title: string
  onPress(): void
  /** `neutral` (the default) is the quiet capsule; `gradient` the action one. */
  tone?: "neutral" | "gradient"
  icon?: IconName
}

/** Where a row's funds stand: in, out, still on their way, or failed, which the last two badge. */
export type ActivityTone = "credit" | "debit" | keyof Palette["tone"]

export interface ActivityRowProps {
  /** Such as "@ada" or "Deposit". */
  counterparty: string
  /** Such as "Today, 12:00". */
  timestamp: string
  /** The signed figure. */
  amount: string
  /** Its label leads the line under the name, before the time. */
  status?: { label: string; tone: BadgeTone }
  /** The disc before the name: its glyph, and the tone that badges its corner, with the tone's glyph or `badge`. */
  mark: { icon: IconName; tone: ActivityTone; badge?: IconName }
  /** The figure is struck out, as its money never moved. Absent, a failed row's is. */
  struck?: boolean
  /** Buttons under the row, such as Share and Copy. */
  actions?: readonly ActivityRowAction[]
  /** Makes the top of the row a button; the actions stay their own. */
  onPress?(): void
  accessibilityLabel?: string
}

const BADGE: Record<keyof Palette["tone"], IconName> = { pending: "circle-notch", failed: "x-bold" }

/** A transaction's outlined tile in a feed: its disc, who it was with, when, and the amount. */
export function ActivityRow({
  counterparty,
  timestamp,
  amount,
  status,
  mark,
  struck = mark.tone === "failed",
  actions = [],
  onPress,
  accessibilityLabel,
}: ActivityRowProps) {
  const styles = useStyles()
  const { color, tone: tones } = usePalette()
  const badged = mark.tone === "pending" || mark.tone === "failed" ? mark.tone : undefined
  const top = (
    <>
      <View style={styles.mark}>
        <Icon name={mark.icon} size={size.rowGlyph} color={color.textPrimary} />
        {badged && (
          <View style={[styles.badge, { backgroundColor: tones[badged].fill }]}>
            <Icon
              name={mark.badge ?? BADGE[badged]}
              size={size.badgeIcon}
              color={tones[badged].glyph}
            />
          </View>
        )}
      </View>
      <View style={styles.who}>
        <Text variant="label" numberOfLines={1}>
          {counterparty}
        </Text>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {status ? `${status.label} · ${timestamp}` : timestamp}
        </Text>
      </View>
      <Text
        variant="label"
        style={[mark.tone === "credit" && styles.credit, struck && styles.struck]}
      >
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
          {actions.map(({ title: label, onPress: act, tone = "neutral", icon }) => {
            const ink = tone === "gradient" ? color.white : color.textPrimary
            return (
              <Pressable
                key={label}
                accessibilityRole="button"
                onPress={act}
                style={({ pressed }) => [styles.action, styles[tone], pressed && pressable.pressed]}
              >
                {icon && <Icon name={icon} size={size.rowActionIcon} color={ink} />}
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
  row: {
    gap: space[16],
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderRadius: radius[16],
    borderWidth: 1,
    borderColor: color.tile,
    backgroundColor: color.canvas,
  },
  top: { flexDirection: "row", alignItems: "center", gap: space[16] },
  mark: {
    width: size.rowMark,
    height: size.rowMark,
    borderRadius: radius.full,
    backgroundColor: color.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    right: -space[4],
    bottom: -space[4],
    width: size.rowBadge,
    height: size.rowBadge,
    borderRadius: radius.full,
    borderWidth: 2,
    borderColor: color.canvas,
    alignItems: "center",
    justifyContent: "center",
  },
  who: { flex: 1, gap: space[2] },
  credit: { color: color.good },
  struck: { color: color.textSecondary, textDecorationLine: "line-through" },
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
}))
