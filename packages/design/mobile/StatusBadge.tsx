import { View } from "react-native"
import { statusTones, type StatusTone } from "../core/src/components"
import { Icon, type IconName } from "./Icon"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export type BadgeTone = StatusTone

export interface StatusBadgeProps {
  label: string
  tone: BadgeTone
  icon?: IconName
}

/** A status in a small capsule, its word in the status's color, after an icon when it has one. */
export function StatusBadge({ label, tone, icon }: StatusBadgeProps) {
  const styles = useStyles()
  const { badge } = usePalette()
  const ink = badge[tone]
  return (
    <View style={styles.badge}>
      {icon && <Icon name={icon} size={size.badgeLeadIcon} color={ink} />}
      <Text variant="captionMed" style={{ color: ink }}>
        {label}
      </Text>
      {statusTones[tone].clock && <Icon name="clock" size={size.badgeIcon} color={ink} />}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[6],
    paddingVertical: space[4],
    paddingHorizontal: space[10],
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
}))
