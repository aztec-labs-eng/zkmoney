import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { ActivityRowSkeleton, Card, MoreButton, space, Text, TextTabs } from "@obsidion/mobile-ds"
import { isListed } from "../../logic/activity/activity"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { copy } from "./HomeTransactions.copy"

type Tab = keyof typeof copy.tabs

const TABS = (Object.keys(copy.tabs) as Tab[]).map((key) => ({ key, label: copy.tabs[key] }))

/** Home's recent activity: two tabs over the feed, and its three newest rows. */
export function HomeTransactions({
  activity,
  onOpen,
  onViewAll,
}: {
  activity?: EngineActivity
  onOpen(item: ActivityItem): void
  onViewAll(): void
}) {
  const [tab, setTab] = useState<Tab>("transactions")
  const items = (activity?.items ?? []).filter(isListed)
  const visible = (tab === "pending" ? items.filter((item) => item.pending) : items).slice(0, 3)
  const now = Date.now()
  return (
    <Card tone="surface" padding={space[16]} style={styles.card}>
      <View style={styles.bar}>
        <TextTabs items={TABS} value={tab} onChange={setTab} />
        <MoreButton label={copy.viewAll} onPress={onViewAll} />
      </View>
      <View style={styles.rows}>
        {!activity?.complete && <ActivityRowSkeleton rows={3} />}
        {activity?.complete &&
          visible.map((item) => (
            <ActivityItemRow key={item.id} item={item} now={now} onOpen={onOpen} />
          ))}
        {activity?.complete && visible.length === 0 && (
          <Text variant="field" tone="secondary" align="center" style={styles.empty}>
            {tab === "pending" ? copy.emptyPending : copy.empty}
          </Text>
        )}
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  card: { gap: space[16] },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rows: { gap: space[8] },
  empty: { paddingVertical: space[16] },
})
