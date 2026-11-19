import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles } from "./theme"

/** A small capsule label, such as the currency beside an amount. */
export function Pill({ label }: { label: string }) {
  const styles = useStyles()
  return (
    <Text variant="fineMed" style={styles.pill}>
      {label}
    </Text>
  )
}

const useStyles = themedStyles(({ color }) => ({
  pill: {
    paddingHorizontal: space[12],
    paddingVertical: space[6],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.chip,
  },
}))
