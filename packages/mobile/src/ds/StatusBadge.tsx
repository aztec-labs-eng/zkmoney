import { StyleSheet, View } from "react-native"
import { Icon } from "./Icon"
import { Text } from "./Text"
import { badge, radius, shadow, size, space } from "./tokens"

export type BadgeTone = keyof typeof badge

const CLOCK: ReadonlySet<BadgeTone> = new Set(["pending", "awaitingClaim", "request"])

/** The web design system's `StatusBadge`: the tiny capsule under a row's amount. */
export function StatusBadge({ label, tone }: { label: string; tone: BadgeTone }) {
  const { text, fill } = badge[tone]
  return (
    <View style={[styles.badge, { backgroundColor: fill }]}>
      <Text variant="fine" style={{ color: text }}>
        {label}
      </Text>
      {CLOCK.has(tone) && <Icon name="clock" size={size.badgeIcon} color={text} />}
    </View>
  )
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[2],
    paddingHorizontal: space[8],
    borderRadius: radius.full,
    boxShadow: shadow.badge,
  },
})
