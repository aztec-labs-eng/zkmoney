import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles } from "./theme"

/** A small capsule label, such as the currency beside an amount. `brand` sits on the action gradient. */
export function Pill({ label, tone = "chip" }: { label: string; tone?: "chip" | "brand" }) {
  const styles = useStyles()
  return (
    <Text
      variant="fineMed"
      tone={tone === "brand" ? "white" : "primary"}
      style={[styles.pill, tone === "brand" && styles.brand]}
    >
      {label}
    </Text>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  pill: {
    paddingHorizontal: space[12],
    paddingVertical: space[6],
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.chip,
  },
  brand: {
    paddingHorizontal: space[8],
    paddingVertical: space[2],
    backgroundColor: color.action,
    backgroundImage: gradient.brand,
  },
}))
