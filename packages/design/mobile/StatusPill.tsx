import { View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface StatusPillProps {
  label: string
  icon?: IconName
  /** The words' and the icon's color: `warn` for a wait, `bad` for a failure. */
  tone?: "control" | "warn" | "bad"
  /** What it says still runs: a spinner leads, in the icon's place. */
  busy?: boolean
}

/** A capsule of status, Pill's with an icon or a spinner before its words: Connecting to zk.money. */
export function StatusPill({ label, icon, tone = "control", busy }: StatusPillProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const ink = tone === "control" ? color.textSecondary : color[tone]
  return (
    <View style={styles.pill} accessible accessibilityLabel={label} accessibilityState={{ busy }}>
      {busy ? (
        <GradientSpinner size={size.badgeLeadIcon} />
      ) : (
        icon && <Icon name={icon} size={size.badgeLeadIcon} color={ink} />
      )}
      <Text variant="captionMed" style={{ color: ink }}>
        {label}
      </Text>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: space[6],
    paddingVertical: space[6],
    paddingHorizontal: space[12],
    borderRadius: radius.full,
    backgroundColor: color.tile,
  },
}))
