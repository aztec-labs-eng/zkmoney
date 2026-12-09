import { StyleSheet, View } from "react-native"
import { Disc } from "./Disc"
import type { IconName } from "./Icon"
import { Text } from "./Text"
import { size, space } from "./tokens"

/** What a page with nothing to list shows: the redesign's empty state, a quiet disc with an icon. */
export function EmptyState({
  icon,
  title,
  body,
}: {
  icon: IconName
  title: string
  body: string
}) {
  return (
    <View style={styles.empty}>
      <View style={styles.mark}>
        <Disc icon={icon} tone="control" size={size.emptyMark} />
      </View>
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
  mark: { marginBottom: space[4] },
  body: { maxWidth: size.emptyCopy },
})
