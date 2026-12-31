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
  badge?: keyof Palette["tone"]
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
      {badge && <CornerBadge tone={badge} size={size.outcomeBadge} />}
    </View>
  )
}

const BADGES: Record<keyof Palette["tone"], IconName> = {
  pending: "circle-notch",
  failed: "x-bold",
}

/**
 * The badge on a disc's lower right corner, in a ring of the page's color: a pending payment's
 * ring or a failed one's cross, else `glyph`. An activity row's disc wears it too.
 */
export function CornerBadge({
  tone,
  glyph = BADGES[tone],
  size: diameter,
}: {
  tone: keyof Palette["tone"]
  glyph?: IconName
  size: number
}) {
  const styles = useStyles()
  const { tone: tones } = usePalette()
  return (
    <View
      style={[
        styles.badge,
        { width: diameter, height: diameter, backgroundColor: tones[tone].fill },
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
    borderColor: color.canvas,
    alignItems: "center",
    justifyContent: "center",
  },
}))
