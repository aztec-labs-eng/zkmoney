import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { ActivityRowSkeleton, MoreButton, space, Text } from "@obsidion/mobile-ds"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { copy } from "./HomeTransactions.copy"

/** The wallet page's recent activity: its three newest rows under the section's title. */
export function HomeTransactions({
  activity,
  onOpen,
  onViewAll,
}: {
  activity?: EngineActivity
  onOpen(item: ActivityItem): void
  onViewAll(): void
}) {
  const visible = (activity?.items ?? []).slice(0, 3)
  const now = Date.now()
  return (
    <View style={styles.section}>
      <View style={styles.bar}>
        <Text variant="section" accessibilityRole="header">
          {copy.title}
        </Text>
        <MoreButton label={copy.viewAll} onPress={onViewAll} />
      </View>
      <View style={styles.rows}>
        {!activity?.complete && <ActivityRowSkeleton rows={3} />}
        {activity?.complete &&
          visible.map((item) => (
            <ActivityItemRow key={item.id} item={item} now={now} onOpen={onOpen} />
          ))}
        {activity?.complete && visible.length === 0 && (
          <Text tone="secondary" align="center" style={styles.empty}>
            {copy.empty}
          </Text>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: space[16] },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rows: { gap: space[8] },
  empty: { paddingVertical: space[24] },
})
