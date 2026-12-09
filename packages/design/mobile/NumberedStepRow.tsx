import { View } from "react-native"
import { Text } from "./Text"
import { radius, space, type } from "./tokens"
import { themedStyles } from "./theme"

/** One step of a how-to: its number on a gradient dot, a title and a line. */
export function NumberedStepRow({
  index,
  title,
  body,
}: {
  index: number
  title: string
  body: string
}) {
  const styles = useStyles()
  return (
    <View style={styles.step}>
      <View style={styles.bullet}>
        <Text variant="caption" tone="white" style={styles.number}>
          {String(index)}
        </Text>
      </View>
      <View style={styles.text}>
        <Text variant="bodyBold">{title}</Text>
        <Text variant="caption" tone="secondary">
          {body}
        </Text>
      </View>
    </View>
  )
}

const useStyles = themedStyles(({ gradient }) => ({
  step: { flexDirection: "row", alignItems: "flex-start", gap: space[12] },
  bullet: {
    width: 24,
    height: 24,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundImage: gradient.brand,
  },
  number: { fontFamily: type.heading.fontFamily },
  text: { flex: 1, gap: space[2] },
}))
