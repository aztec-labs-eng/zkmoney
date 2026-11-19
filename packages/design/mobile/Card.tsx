import { StyleSheet, View, type ViewProps } from "react-native"
import { color, radius } from "./tokens"

/** A surface that lifts content off the page: the redesign's tile. */
export function Card({ padding, style, ...view }: ViewProps & { padding?: number }) {
  return <View {...view} style={[styles.card, { padding }, style]} />
}

const styles = StyleSheet.create({
  card: { borderRadius: radius[16], backgroundColor: color.tile },
})
