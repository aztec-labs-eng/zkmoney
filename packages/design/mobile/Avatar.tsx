import { Text, View } from "react-native"
import { font, radius, size } from "./tokens"
import { themedStyles } from "./theme"

/** A person's initial on a disc. */
export function Avatar({ name, size: diameter = size.avatar }: { name: string; size?: number }) {
  const styles = useStyles()
  const initial = (name.trim().replace(/^@/, "")[0] ?? "?").toUpperCase()
  return (
    <View style={[styles.disc, { width: diameter, height: diameter }]}>
      <Text style={[styles.initial, { fontSize: diameter * 0.375 }]}>{initial}</Text>
    </View>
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
