import { Pressable, StyleSheet, View } from "react-native"
import { Avatar } from "./Avatar"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { StatusBadge, type BadgeTone } from "./StatusBadge"
import { Text } from "./Text"
import { color, gradient, radius, shadow, size, space } from "./tokens"

export interface ActivityRowAction {
  title: string
  onPress(): void
  /** `neutral` (the default) is the translucent capsule; `gradient` the brand one. */
  tone?: "neutral" | "gradient"
  icon?: IconName
}

export interface ActivityRowProps {
  /** Such as "@ada" or "Deposit". */
  counterparty: string
  /** Such as "Today, 12:00". */
  timestamp: string
  /** The signed figure; a leading "+" draws it green. */
  amount: string
  status?: { label: string; tone: BadgeTone }
  /** A name draws its Avatar; an icon draws it on the brand gradient disc. */
  avatar: { name: string } | { icon: IconName }
  /** Buttons under the row, such as Share and Copy. */
  actions?: readonly ActivityRowAction[]
  /** Makes the top of the row a button; the actions stay their own. */
  onPress?(): void
  accessibilityLabel?: string
}

/** The web design system's `ActivityListRow`: a transaction's card in a feed. */
export function ActivityRow({
  counterparty,
  timestamp,
  amount,
  status,
  avatar,
  actions = [],
  onPress,
  accessibilityLabel,
}: ActivityRowProps) {
  const credit = amount.trim().startsWith("+")
  const top = (
    <>
      {"name" in avatar ? (
        <Avatar name={avatar.name} />
      ) : (
        <View style={styles.glyph}>
          <Icon name={avatar.icon} size={size.rowGlyph} color={color.white} />
        </View>
      )}
      <View style={styles.who}>
        <Text variant="label" numberOfLines={1}>
          {counterparty}
        </Text>
        <Text variant="caption" tone="secondary">
          {timestamp}
        </Text>
      </View>
      <View style={styles.right}>
        <Text variant="label" style={credit && styles.credit}>
          {amount}
        </Text>
        {status && <StatusBadge label={status.label} tone={status.tone} />}
      </View>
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
          {actions.map(({ title: label, onPress: act, tone = "neutral", icon }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              onPress={act}
              style={({ pressed }) => [styles.action, styles[tone], pressed && pressable.pressed]}
            >
              {icon && <Icon name={icon} size={size.rowActionIcon} color={color.white} />}
              <Text variant="bodyBold" tone="white" numberOfLines={1}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    gap: space[12],
    padding: space[12],
    borderRadius: radius[12],
    backgroundColor: color.group,
    boxShadow: shadow.rowRim,
  },
  top: { flexDirection: "row", alignItems: "center", gap: space[8] },
  glyph: {
    width: size.avatar,
    height: size.avatar,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundImage: gradient.brand,
  },
  who: { flex: 1, gap: space[4] },
  right: { alignItems: "flex-end", gap: space[4] },
  credit: { color: color.good },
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
  neutral: { backgroundColor: color.pill, boxShadow: shadow.rowRim },
  gradient: { backgroundImage: gradient.brand },
})
