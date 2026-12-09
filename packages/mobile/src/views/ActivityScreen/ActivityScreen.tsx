import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import {
  ActivityRowSkeleton,
  Chip,
  GroupLabel,
  ScreenHeader,
  size,
  space,
  Text,
  usePageSides,
} from "@obsidion/mobile-ds"
import { activityGroups, FILTERS, type ActivityFilter } from "../../logic/activity/activity"
import { copy as filters } from "../../logic/activity/activity.copy"
import { fill } from "../../logic/fill/fill"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { copy } from "./ActivityScreen.copy"

/** The rows the page shows at first, and adds each time it nears its end. */
export const ROWS_PER_PAGE = 50

/**
 * The Activity page, which opens over Wallet: the account's whole feed, filtered by the chips and
 * grouped by day. The chips stay on one line that scrolls sideways from edge to edge.
 */
export function ActivityScreen({
  activity,
  limit,
  initialFilter = "All",
  onOpen,
  onBack,
}: {
  activity?: EngineActivity
  /** How many rows to show, newest first. */
  limit: number
  /** The filter the page opens on, as the search's Paylinks opens it on Pending. */
  initialFilter?: ActivityFilter
  onOpen(item: ActivityItem): void
  onBack(): void
}) {
  const sides = usePageSides()
  const [filter, setFilter] = useState<ActivityFilter>(initialFilter)
  const items = activity?.items ?? []
  const now = Date.now()
  const groups = activityGroups(items, filter, limit, now)
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={[styles.chips, { marginLeft: -sides.left, marginRight: -sides.right }]}
        contentContainerStyle={[
          styles.chipRow,
          { paddingLeft: sides.left, paddingRight: sides.right },
        ]}
      >
        {FILTERS.map((key) => (
          <Chip
            key={key}
            label={filters.filters[key]}
            active={filter === key}
            onPress={() => setFilter(key)}
          />
        ))}
      </ScrollView>
      {!activity?.complete && <ActivityRowSkeleton rows={5} />}
      {activity?.complete && groups.length > 0 && (
        <View style={styles.list}>
          {groups.map(([label, group]) => (
            <View key={label} style={styles.group}>
              <GroupLabel>{label}</GroupLabel>
              {group.map((item) => (
                <ActivityItemRow key={item.id} item={item} now={now} onOpen={onOpen} />
              ))}
            </View>
          ))}
        </View>
      )}
      {activity?.complete && groups.length === 0 && (
        <View style={styles.empty}>
          <Text tone="secondary" align="center">
            {items.length === 0
              ? copy.empty
              : filter === "Failed"
              ? copy.emptyFailed
              : filter === "Savings"
              ? copy.emptySavings
              : fill(copy.emptyFilter, { filter: filters.filters[filter].toLowerCase() })}
          </Text>
        </View>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  chips: { flexGrow: 0 },
  chipRow: { gap: space[8] },
  list: { gap: space[24] },
  group: { gap: space[8] },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
})
