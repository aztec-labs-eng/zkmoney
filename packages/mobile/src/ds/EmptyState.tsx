import { Image, StyleSheet, View } from "react-native"
import { Text } from "./Text"
import { art as sizes, size, space } from "./tokens"

const ART = {
  contacts: require("../../assets/empty-contacts.webp"),
  chat: require("../../assets/empty-txns.webp"),
} as const

/** What a page with nothing to list shows: the web's `ww-empty`, with its illustration. */
export function EmptyState({
  art,
  title,
  body,
}: {
  art: keyof typeof ART
  title: string
  body: string
}) {
  return (
    <View style={styles.empty}>
      <Image source={ART[art]} style={[sizes[art], styles.art]} accessibilityIgnoresInvertColors />
      <Text variant="heading" align="center" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="body" tone="secondary" align="center" style={styles.body}>
        {body}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[12],
    paddingVertical: space[24],
  },
  art: { marginBottom: space[12] },
  body: { maxWidth: size.emptyCopy },
})
