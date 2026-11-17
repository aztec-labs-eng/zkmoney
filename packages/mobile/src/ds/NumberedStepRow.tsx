import { StyleSheet, View } from "react-native"
import { Text } from "./Text"
import { gradient, radius, space, type } from "./tokens"

/** One step of a how-to: its number on a gradient dot, a title and a line. */
export function NumberedStepRow({
  number,
  title,
  body,
}: {
  number: number
  title: string
  body: string
}) {
  return (
    <View style={styles.step}>
      <View style={styles.bullet}>
        <Text variant="caption" tone="white" style={styles.number}>
          {String(number)}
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

const styles = StyleSheet.create({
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
})
