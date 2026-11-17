import { StyleSheet, Text, View } from "react-native"
import { avatarColors } from "../core/src/avatars"
import { color, font, radius, size } from "./tokens"

/** The web design system's `GradientInitialAvatar`, without its ring. */
export function Avatar({
  name,
  colorKey = name,
  size: diameter = size.avatar,
}: {
  name: string
  /** What picks the gradient, when it is not the name: a contact's tag, whatever they are called. */
  colorKey?: string
  size?: number
}) {
  const [from, to] = avatarColors(colorKey)
  const initial = (name.trim().replace(/^@/, "")[0] ?? "?").toUpperCase()
  return (
    <View
      style={[
        styles.disc,
        {
          width: diameter,
          height: diameter,
          backgroundImage: `linear-gradient(135deg, ${from} 0%, ${to} 100%)`,
        },
      ]}
    >
      <Text style={[styles.initial, { fontSize: diameter * 0.42 }]}>{initial}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  disc: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  initial: { fontFamily: font.semiBold, color: color.white },
})
