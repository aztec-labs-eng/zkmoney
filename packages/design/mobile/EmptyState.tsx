import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Disc } from "./Disc"
import type { IconName } from "./Icon"
import { Text } from "./Text"
import { size, space } from "./tokens"

export type EmptyStateProps = {
  title: string
  body: string
} & (
  | { icon: IconName; art?: never }
  | {
      icon?: never
      /** In the disc's place, such as a `MarkStack` of what is held and what is coming. */
      art: ReactNode
    }
)

/**
 * What a page with nothing to list shows: the redesign's empty state, a quiet disc with an icon, or
 * `art` in the disc's place.
 */
export function EmptyState({ icon, art, title, body }: EmptyStateProps) {
  return (
    <View style={styles.empty}>
      <View style={styles.mark}>
        {icon ? <Disc icon={icon} tone="control" size={size.emptyMark} /> : art}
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
