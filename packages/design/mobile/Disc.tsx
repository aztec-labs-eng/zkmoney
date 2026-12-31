import { StyleSheet, Text, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { opacity, radius, size, space, type, type Palette } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface DiscProps {
  icon?: IconName
  letter?: string
  size?: number
  /**
   * `control` is a search result's quiet mark. `warn`, `bad` and `good` put the icon in that color on
   * the control fill, as a notice that something waits, went wrong or is on its way. `onBrand` sits on
   * the action fill, as the search result Go takes: a faint white disc under a white icon.
   */
  tone?: "brand" | "control" | "warn" | "bad" | "good" | "onBrand"
  /** `tile` is an option's mark: a rounded square. */
  shape?: "round" | "tile"
  /** A badge on its corner: a failed payment's cross, or a pending one's ring. */
  badge?: CornerState
}

/** A disc holding an icon or a letter: a badge, an option's mark, the check on a finished payment. */
export function Disc({
  icon,
  letter,
  size: diameter = 52,
  tone = "brand",
  shape = "round",
  badge,
}: DiscProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const ink =
    tone === "brand" || tone === "onBrand"
      ? color.white
      : tone === "control"
      ? color.textPrimary
      : color[tone]
  return (
    <View
      style={[
        styles.disc,
        { width: diameter, height: diameter },
        tone === "brand" ? styles.brand : tone === "onBrand" ? undefined : styles.control,
        shape === "tile" && styles.tile,
      ]}
    >
      {tone === "onBrand" && <View style={[styles.onBrand, shape === "tile" && styles.tile]} />}
      {icon && <Icon name={icon} size={diameter / 2} color={ink} />}
      {letter && (
        <Text style={[styles.letter, { fontSize: diameter * 0.42, color: ink }]}>
          {letter.toUpperCase()}
        </Text>
      )}
      {badge && <CornerBadge state={badge} size={size.outcomeBadge} />}
    </View>
  )
}

/** Where what a disc marks stands: on its way, failed, waiting on something, or to be recovered. */
export type CornerState = "progress" | "failed" | "waiting" | "recovery"

const BADGES: Record<CornerState, { glyph: IconName; tone: keyof Palette["tone"] }> = {
  progress: { glyph: "circle-notch", tone: "pending" },
  failed: { glyph: "x-bold", tone: "failed" },
  waiting: { glyph: "clock-line", tone: "waiting" },
  recovery: { glyph: "alert-line", tone: "failed" },
}

/**
 * The badge on a disc's lower right corner, in a ring of the color it sits on: the page's, or the
 * tile's for a row in a card. `label` says it to a screen reader.
 */
export function CornerBadge({
  state,
  label,
  ring = "canvas",
  size: diameter,
}: {
  state: CornerState
  label?: string
  ring?: "canvas" | "tile"
  size: number
}) {
  const styles = useStyles()
  const { color, tone: tones } = usePalette()
  const { glyph, tone } = BADGES[state]
  return (
    <View
      accessibilityLabel={label}
      style={[
        styles.badge,
        {
          width: diameter,
          height: diameter,
          borderColor: color[ring],
          backgroundColor: tones[tone].fill,
        },
      ]}
    >
      <Icon name={glyph} size={size.badgeIcon} color={tones[tone].glyph} />
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  brand: { backgroundColor: color.action, backgroundImage: gradient.brand },
  control: { backgroundColor: color.control },
  onBrand: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius.full,
    backgroundColor: color.white,
    opacity: opacity.onBrandDisc,
  },
  tile: { borderRadius: radius[8] },
  letter: { fontFamily: type.title.fontFamily },
  badge: {
    position: "absolute",
    right: -space[4],
    bottom: -space[4],
    borderRadius: radius.full,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
}))
