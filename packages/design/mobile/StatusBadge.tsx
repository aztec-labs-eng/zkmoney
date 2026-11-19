import { StyleSheet, View } from "react-native"
import { statusTones, type StatusTone } from "../core/src/components"
import { Icon } from "./Icon"
import { Text } from "./Text"
import { badge, color, radius, size, space } from "./tokens"

export type BadgeTone = StatusTone

/** A transaction's status in a small capsule, its word in the status's color. */
export function StatusBadge({ label, tone }: { label: string; tone: BadgeTone }) {
  const ink = badge[tone]
  return (
    <View style={styles.badge}>
      <Text variant="captionMed" style={{ color: ink }}>
        {label}
      </Text>
      {statusTones[tone].clock && <Icon name="clock" size={size.badgeIcon} color={ink} />}
    </View>
  )
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
})
