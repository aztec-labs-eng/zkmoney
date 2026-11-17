import { StyleSheet, View } from "react-native"
import { statusTones, type StatusTone } from "../core/src/components"
import { Icon } from "./Icon"
import { Text } from "./Text"
import { badge, radius, shadow, size, space } from "./tokens"

export type BadgeTone = StatusTone

/** The web design system's `StatusBadge`: the tiny capsule under a row's amount. */
export function StatusBadge({ label, tone }: { label: string; tone: BadgeTone }) {
  const { text, fill } = badge[tone]
  return (
    <View style={[styles.badge, { backgroundColor: fill }]}>
      <Text variant="fine" style={{ color: text }}>
        {label}
      </Text>
      {statusTones[tone].clock && <Icon name="clock" size={size.badgeIcon} color={text} />}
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
