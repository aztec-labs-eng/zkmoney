import { View } from "react-native"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface CountBadgeProps {
  count: number
  /** What a screen reader says for it, such as "3 waiting on you"; else the count alone. */
  label?: string
  /** `neutral` is the quiet pill beside a group's label; `brand` (the default) asks to be seen. */
  tone?: "brand" | "neutral"
}

/** A small pill holding a count, such as the requests waiting on the account. */
export function CountBadge({ count, label, tone = "brand" }: CountBadgeProps) {
  const styles = useStyles()
  return (
    <View style={[styles.pill, styles[tone]]}>
      <Text
        variant="fineMed"
        tone={tone === "brand" ? "white" : "secondary"}
        accessibilityLabel={label}
      >
        {String(count)}
      </Text>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  pill: {
    minWidth: size.countBadge,
    minHeight: size.countBadge,
    paddingHorizontal: space[6],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  brand: { backgroundColor: color.action },
  neutral: { backgroundColor: color.control },
}))
