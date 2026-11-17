import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import {
  ActivityRowSkeleton,
  Card,
  Chip,
  ChipRow,
  color,
  GroupLabel,
  radius,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import {
  FILTERS,
  groupByDay,
  isListed,
  matches,
  type ActivityFilter,
} from "../../logic/activity/activity"
import { copy as filters } from "../../logic/activity/activity.copy"
import { fill } from "../../logic/fill/fill"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { copy } from "./ActivityScreen.copy"

/** The rows the page shows at first, and adds each time it nears its end. */
export const ROWS_PER_PAGE = 50

/** The Activity page: the account's whole feed, filtered by the chips and grouped by day. */
export function ActivityScreen({
  activity,
  limit,
  onOpen,
}: {
  activity?: EngineActivity
  /** How many rows to show, newest first. */
  limit: number
  onOpen(item: ActivityItem): void
}) {
  const [filter, setFilter] = useState<ActivityFilter>("All")
  const items = (activity?.items ?? []).filter(isListed)
  const now = Date.now()
  const groups = groupByDay(items.filter((item) => matches(item, filter)).slice(0, limit), now)
  return (
    <Card style={styles.panel}>
      <Text variant="title" align="center" accessibilityRole="header">
        {copy.title}
      </Text>
      <ChipRow>
        {FILTERS.map((key) => (
          <Chip
            key={key}
            label={filters.filters[key]}
            active={filter === key}
            onPress={() => setFilter(key)}
          />
        ))}
      </ChipRow>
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
              : fill(copy.emptyFilter, { filter: filters.filters[filter].toLowerCase() })}
          </Text>
        </View>
      )}
    </Card>
  )
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    gap: space[24],
    paddingHorizontal: space[16],
    paddingTop: space[24],
    paddingBottom: space[40],
  },
  list: {
    gap: space[24],
    paddingVertical: space[16],
    paddingHorizontal: space[8],
    borderRadius: radius[12],
    backgroundColor: color.glass,
  },
  group: { gap: space[8] },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
})
