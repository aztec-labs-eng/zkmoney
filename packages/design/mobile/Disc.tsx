import { Text, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { radius, type } from "./tokens"
import { themedStyles, usePalette } from "./theme"

export interface DiscProps {
  icon?: IconName
  letter?: string
  size?: number
  /**
   * `control` is a search result's quiet mark. `warn`, `bad` and `good` put the icon in that color on
   * the control fill, as a notice that something waits, went wrong or is on its way.
   */
  tone?: "brand" | "control" | "warn" | "bad" | "good"
  /** `tile` is an option's mark: a rounded square. */
  shape?: "round" | "tile"
}

/** A disc holding an icon or a letter: a badge, an option's mark, the check on a finished payment. */
export function Disc({
  icon,
  letter,
  size: diameter = 52,
  tone = "brand",
  shape = "round",
}: DiscProps) {
  const styles = useStyles()
  const { color } = usePalette()
  const ink = tone === "brand" ? color.white : tone === "control" ? color.textPrimary : color[tone]
  return (
    <View
      style={[
        styles.disc,
        { width: diameter, height: diameter },
        tone === "brand" ? styles.brand : styles.control,
        shape === "tile" && styles.tile,
      ]}
    >
      {icon && <Icon name={icon} size={diameter / 2} color={ink} />}
      {letter && (
        <Text style={[styles.letter, { fontSize: diameter * 0.42, color: ink }]}>
          {letter.toUpperCase()}
        </Text>
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  brand: { backgroundColor: color.action, backgroundImage: gradient.brand },
  control: { backgroundColor: color.control },
  tile: { borderRadius: radius[8] },
  letter: { fontFamily: type.title.fontFamily },
}))
