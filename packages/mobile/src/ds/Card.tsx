import { StyleSheet, View, type ViewProps } from "react-native"
import { color, radius } from "./tokens"

/**
 * A rimmed surface that lifts content off the page. `glass` is a page's panel; `sheet` is the
 * opaque card a waiting state sits in.
 */
export function Card({ tone = "glass", style, ...view }: ViewProps & { tone?: "glass" | "sheet" }) {
  return <View {...view} style={[styles.card, styles[tone], style]} />
}

const styles = StyleSheet.create({
  card: { borderWidth: 1 },
  glass: { borderRadius: radius[16], borderColor: color.glassRim, backgroundColor: color.glass },
  sheet: { borderRadius: radius[32], borderColor: color.cardRim, backgroundColor: color.sheet },
})
