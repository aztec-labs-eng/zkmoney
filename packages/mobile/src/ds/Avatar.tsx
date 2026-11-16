import { StyleSheet, Text, View } from "react-native"
import { avatarPairs, color, font, radius, size } from "./tokens"

/**
 * The gradient pair a name takes, the same on every surface: the web's hash, JS-style
 * `(h << 5) - h + charCode` with 32-bit wrap over the lowercased key.
 */
export function avatarColors(key: string): readonly [string, string] {
  const k = key.toLowerCase()
  let h = 0
  for (let i = 0; i < k.length; i++) {
    h = ((h << 5) - h + k.charCodeAt(i)) | 0
  }
  return avatarPairs[Math.abs(h) % avatarPairs.length]
}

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
