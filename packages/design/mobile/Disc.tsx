import { StyleSheet, Text, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { color, gradient, radius, type } from "./tokens"

export interface DiscProps {
  icon?: IconName
  letter?: string
  size?: number
  /** `control` is a search result's quiet mark. */
  tone?: "brand" | "control"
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
  const ink = tone === "brand" ? color.white : color.textPrimary
  return (
    <View
      style={[
        styles.disc,
        { width: diameter, height: diameter },
        styles[tone],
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

const styles = StyleSheet.create({
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  brand: { backgroundColor: color.action, backgroundImage: gradient.brand },
  control: { backgroundColor: color.control },
  tile: { borderRadius: radius[8] },
  letter: { fontFamily: type.title.fontFamily },
})
