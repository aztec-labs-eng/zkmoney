import { Pressable, Text, View } from "react-native"
import { pressable } from "./pressable"
import { font, radius, size } from "./tokens"
import { themedStyles } from "./theme"

/**
 * A person's initial on a disc. With `onPress`, a button that `label` names. Without it, it can be
 * the face of a `Menu`, as the top bar's menu button is.
 */
export function Avatar({
  name,
  size: diameter = size.avatar,
  label,
  onPress,
}: {
  name: string
  size?: number
  label?: string
  onPress?(): void
}) {
  const styles = useStyles()
  const initial = (name.trim().replace(/^@/, "")[0] ?? "?").toUpperCase()
  const disc = (pressed: boolean) => (
    <View style={[styles.disc, { width: diameter, height: diameter }, pressed && pressable.pressed]}>
      <Text style={[styles.initial, { fontSize: diameter * 0.375 }]}>{initial}</Text>
    </View>
  )
  if (!onPress) return disc(false)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label ?? name} onPress={onPress}>
      {({ pressed }) => disc(pressed)}
    </Pressable>
  )
}

const useStyles = themedStyles(({ color }) => ({
  disc: {
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.control,
  },
  initial: { fontFamily: font.semiBold, color: color.textPrimary },
}))
