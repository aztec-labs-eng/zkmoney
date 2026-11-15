import { StyleSheet, Text, View } from "react-native"
import { Icon, type IconName } from "./Icon"
import { color, gradient, radius, type } from "./tokens"

export interface DiscProps {
  icon?: IconName
  letter?: string
  size?: number
  tone?: "brand" | "avatar"
}

/** A gradient disc holding an icon or a letter: an avatar, a badge, the paylink mark. */
export function Disc({ icon, letter, size: diameter = 52, tone = "brand" }: DiscProps) {
  return (
    <View
      style={[styles.disc, { width: diameter, height: diameter, backgroundImage: gradient[tone] }]}
    >
      {icon && <Icon name={icon} size={diameter / 2} color={color.white} />}
      {letter && (
        <Text style={[styles.letter, { fontSize: diameter * 0.42 }]}>{letter.toUpperCase()}</Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  letter: { fontFamily: type.title.fontFamily, color: color.white },
})
