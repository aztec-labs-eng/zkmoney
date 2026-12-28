import { View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { GradientSpinner } from "./Spinner"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface StatusPillProps {
  label: string
  icon?: IconName
  /**
   * The words' and the icon's color: `warn` for a wait, `bad` for a failure. `pending`, money on its
   * way, and `failed`, a payment that didn't go through, take an activity row's badge colors, its
   * fill included.
   */
  tone?: "control" | "warn" | "bad" | "pending" | "failed"
  /** What it says still runs: a spinner leads, in the icon's place. */
  busy?: boolean
}

/** A capsule of status, Pill's with an icon or a spinner before its words: Connecting to zk.money. */
export function StatusPill({ label, icon, tone = "control", busy }: StatusPillProps) {
  const styles = useStyles()
  const { color, tone: tones } = usePalette()
  const ink =
    tone === "control"
      ? color.textSecondary
      : tone === "pending" || tone === "failed"
      ? tones[tone].glyph
      : color[tone]
  return (
    <View
      style={[
        styles.pill,
        (tone === "pending" || tone === "failed") && { backgroundColor: tones[tone].fill },
      ]}
      accessible
      accessibilityLabel={label}
      accessibilityState={{ busy }}
    >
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
