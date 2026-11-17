import { StyleSheet, Text, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { color, gradient, radius, type } from "./tokens"

export interface DiscProps {
  icon?: IconName
  letter?: string
  size?: number
  /** `glass` is the web's `IconCircle`, a search result's mark. */
  tone?: "brand" | "avatar" | "glass"
}

/** A disc holding an icon or a letter: an avatar, a badge, the paylink mark. */
export function Disc({ icon, letter, size: diameter = 52, tone = "brand" }: DiscProps) {
  const fill = tone === "glass" ? styles.glass : { backgroundImage: gradient[tone] }
  return (
    <View style={[styles.disc, { width: diameter, height: diameter }, fill]}>
      {icon && <Icon name={icon} size={diameter / 2} color={color.white} />}
      {letter && (
        <Text style={[styles.letter, { fontSize: diameter * 0.42 }]}>{letter.toUpperCase()}</Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  glass: { backgroundColor: color.pill },
  letter: { fontFamily: type.title.fontFamily, color: color.white },
})
