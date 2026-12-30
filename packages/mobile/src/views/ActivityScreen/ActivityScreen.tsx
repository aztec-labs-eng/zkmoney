import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import { useRef, useState } from "react"
import {
  ScrollView,
  StyleSheet,
  View,
  type LayoutRectangle,
  type ScrollViewInstance,
} from "react-native"
import {
  ActivityRowSkeleton,
  Chip,
  GroupLabel,
  RowGroup,
  ScreenHeader,
  size,
  space,
  Text,
  usePageSides,
} from "@obsidion/mobile-ds"
import {
  activityGroups,
  FILTERS,
  settledItems,
  type ActivityFilter,
} from "../../logic/activity/activity"
import { copy as filters } from "../../logic/activity/activity.copy"
import { fill } from "../../logic/fill/fill"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { EntryCards } from "../EntryCards/EntryCards"
import { copy } from "./ActivityScreen.copy"

/** The rows the page shows at first, and adds each time it nears its end. */
export const ROWS_PER_PAGE = 50

/**
 * The Activity page: the ways in to Requests and Paylinks, then everything that settled, filtered by
 * the chips and grouped by day. The chips stay on one line that scrolls sideways from edge to edge,
 * and starts scrolled to show the one that is on.
 */
export function ActivityScreen({
  activity,
  limit,
  initialFilter = "All",
  onOpen,
  onOpenList,
  onBack,
}: {
  activity?: EngineActivity
  /** How many rows to show, newest first. */
  limit: number
  /** The filter the page opens on. */
  initialFilter?: ActivityFilter
  onOpen(item: ActivityItem): void
  /** Opens the open requests or paylinks, from their cards. */
  onOpenList(list: "openRequests" | "openPaylinks"): void
  onBack(): void
}) {
  const sides = usePageSides()
  const [filter, setFilter] = useState<ActivityFilter>(initialFilter)
  const chips = useRef<ScrollViewInstance>(null)
  const firstLayout = useRef<{ row?: number; chip?: LayoutRectangle; shown?: boolean }>({})
  /** Once the row and the initial chip have laid out, scrolls just far enough to show that chip. */
  const showInitialChip = (layout: { row?: number; chip?: LayoutRectangle }) => {
    const seen = Object.assign(firstLayout.current, layout)
    if (seen.shown || seen.row === undefined || !seen.chip) return
    seen.shown = true
    const x = seen.chip.x + seen.chip.width + sides.right - seen.row
    if (x > 0) chips.current?.scrollTo({ x, animated: false })
  }
  const items = settledItems(activity)
  const now = Date.now()
  const groups = activityGroups(items, filter, limit, now)
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      <EntryCards activity={activity} onOpen={onOpenList} />
      <ScrollView
        ref={chips}
        horizontal
        showsHorizontalScrollIndicator={false}
        onLayout={(event) => showInitialChip({ row: event.nativeEvent.layout.width })}
        style={[styles.chips, { marginLeft: -sides.left, marginRight: -sides.right }]}
        contentContainerStyle={[
          styles.chipRow,
          { paddingLeft: sides.left, paddingRight: sides.right },
        ]}
      >
        {FILTERS.map((key) => (
          <View
            key={key}
            onLayout={
              key === initialFilter
                ? (event) => showInitialChip({ chip: event.nativeEvent.layout })
                : undefined
            }
          >
            <Chip
              label={filters.filters[key]}
              active={filter === key}
              onPress={() => setFilter(key)}
            />
          </View>
        ))}
      </ScrollView>
      {!activity?.complete && (
        <RowGroup>
          <ActivityRowSkeleton rows={5} />
        </RowGroup>
      )}
      {activity?.complete && groups.length > 0 && (
        <View style={styles.list}>
          {groups.map(([label, group]) => (
            <View key={label} style={styles.group}>
              <GroupLabel>{label}</GroupLabel>
              <RowGroup>
                {group.map((item) => (
                  <ActivityItemRow
                    key={item.id}
                    item={item}
                    now={now}
                    dated={false}
                    onOpen={onOpen}
                  />
                ))}
              </RowGroup>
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
