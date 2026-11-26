import { View, type ViewProps } from "react-native"
import { radius } from "./tokens"
import { themedStyles } from "./theme"

/** A surface that lifts content off the page: the redesign's tile. */
export function Card({ padding, style, ...view }: ViewProps & { padding?: number }) {
  const styles = useStyles()
  return <View {...view} style={[styles.card, { padding }, style]} />
}

const useStyles = themedStyles(({ color }) => ({
  card: { borderRadius: radius[16], backgroundColor: color.tile },
}))
