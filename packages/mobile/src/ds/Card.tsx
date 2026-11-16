import { StyleSheet, View, type ViewProps } from "react-native"
import { color, radius } from "./tokens"

/**
 * A surface that lifts content off the page. `glass` is a page's rimmed panel; `sheet` is the
 * opaque card a waiting state sits in; `surface` is the rimless card of Home's transactions.
 */
export function Card({
  tone = "glass",
  padding,
  style,
  ...view
}: ViewProps & { tone?: "glass" | "sheet" | "surface"; padding?: number }) {
  return <View {...view} style={[styles[tone], { padding }, style]} />
}

const styles = StyleSheet.create({
  glass: {
    borderWidth: 1,
    borderRadius: radius[16],
    borderColor: color.glassRim,
    backgroundColor: color.glass,
  },
  sheet: {
    borderWidth: 1,
    borderRadius: radius[32],
    borderColor: color.cardRim,
    backgroundColor: color.sheet,
  },
  surface: { borderRadius: radius[12], backgroundColor: color.group },
})
