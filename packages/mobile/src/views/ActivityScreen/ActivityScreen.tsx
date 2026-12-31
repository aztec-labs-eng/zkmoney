import type { ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import filterCopy from "@obsidion/wallet-features/activity/ActivityFilters/ActivityFilters.copy"
import copy from "@obsidion/wallet-features/activity/ActivityScreen/ActivityScreen.copy"
import unreadCopy from "@obsidion/wallet-features/activity/ActivityUnreadNotice/ActivityUnreadNotice.copy"
import entryCopy from "@obsidion/wallet-features/activity/EntryTiles/EntryTiles.copy"
import {
  activeFilters,
  filterTest,
  NO_FILTERS,
  removeFilter,
  type ActiveFilter,
  type ActivityFilters,
} from "@obsidion/wallet-features/activity/activityFilters"
import { StyleSheet, View } from "react-native"
import {
  ActiveFilters,
  ActivityRowSkeleton,
  Callout,
  GroupLabel,
  RoundButton,
  RowGroup,
  ScreenHeader,
  size,
  space,
  Text,
  TextButton,
} from "@obsidion/mobile-ds"
import { useActivityExport } from "../../hooks/useActivityExport"
import { filteredItems, groupByDay } from "../../logic/activity/activity"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { splitWords } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { ActivityItemRow } from "../ActivityItemRow/ActivityItemRow"
import { EntryCards } from "../EntryCards/EntryCards"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { dateWords } from "../FiltersSheet/FiltersSheet"
import { copy as own } from "./ActivityScreen.copy"

/** The rows the page shows at first, and adds each time it nears its end. */
export const ROWS_PER_PAGE = 50

/** A filter's words on its chip over the list. */
function filterWords(active: ActiveFilter, vaults: readonly { id: string; name: string }[]) {
  switch (active.kind) {
    case "account":
      return filterCopy.account[active.value]
    case "vault":
      return vaults.find(({ id }) => id === active.value)?.name ?? active.value
    case "paylinks":
      return entryCopy.paylinks.title
    case "asset":
      return active.value
    case "type":
      return filterCopy.type[active.value]
    case "status":
      return filterCopy.status[active.value]
    case "date":
      return dateWords(active.value)
  }
}

/**
 * The Activity page: a CSV export beside the filters, the ways in to Requests and Paylinks, the
 * filters that are on, each with a way off, then everything that settled and passes them, by day.
 */
export function ActivityScreen({
  engine,
  activity,
  limit,
  filters,
  vaults,
  onFilters,
  onOpenFilters,
  onReadAgain,
  onOpen,
  onOpenList,
  onBack,
}: {
  engine: EngineClient
  activity?: EngineActivity
  /** How many rows to show, newest first. */
  limit: number
  filters: ActivityFilters
  /** Savings' vaults, which name the vault filter. */
  vaults: readonly { id: string; name: string }[]
  onFilters(filters: ActivityFilters): void
  /** Opens the sheet that sets the filters. */
  onOpenFilters(): void
  /** Reads the investing assets again, which the Wallet and Investments filters need. */
  onReadAgain(): void
  onOpen(item: ActivityItem): void
  /** Opens the open requests or paylinks, from their cards. */
  onOpenList(list: "openRequests" | "openPaylinks"): void
  onBack(): void
}) {
  const now = Date.now()
  const applied = activeFilters(filters)
  const items = activity?.complete
    ? filteredItems(activity, filters, filterTest(filters, now))
    : undefined
  const { busy, problem, share } = useActivityExport(engine)
  // As the web's, the file holds the whole account, whatever the other filters are.
  const exports = filters.account === "savings" ? "savings" : "main"
  const exportable =
    !engine.demo &&
    activity?.complete &&
    activity.items.some(({ filed }) => exports === "main" || filed.vaults)
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={own.back} onBack={onBack}>
        {exportable && (
          <RoundButton
            icon="download"
            iconSize={16}
            size={size.sheetButton}
            tone="control"
            label={copy.export}
            disabled={busy}
            onPress={() => void share(exports)}
          />
        )}
        <TextButton
          label={copy.filters}
          lead="equalizer-line"
          count={applied.length}
          accessibilityLabel={
            applied.length > 0
              ? fill(copy.filtersApplied, { count: String(applied.length) })
              : undefined
          }
          onPress={onOpenFilters}
        />
      </ScreenHeader>
      {problem &&
        (problem.failure ? (
          <FailureMessage
            failure={problem.failure}
            reports={engine.reports}
            words={own.exportFailed}
          />
        ) : (
          <Callout tone="bad" {...splitWords(own.exportFailed)} announce />
        ))}
      <EntryCards activity={activity} onOpen={onOpenList} />
      {applied.length > 0 && (
        <ActiveFilters
          labels={applied.map((active) => filterWords(active, vaults))}
          onRemove={(index) => onFilters(removeFilter(filters, applied[index]!))}
          removeLabel={(label) => fill(copy.remove, { label })}
          clearLabel={copy.clearAll}
          onClear={() => onFilters(NO_FILTERS)}
        />
      )}
      {items ? (
        items.length > 0 ? (
          <View style={styles.list}>
            {groupByDay(items.slice(0, limit), now).map(([label, group]) => (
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
        ) : (
          <View style={styles.empty}>
            <Text tone="secondary" align="center">
              {applied.length > 0 ? copy.noMatch : copy.empty}
            </Text>
          </View>
        )
      ) : activity?.complete && activity.investing === "failed" ? (
        <Callout
          tone="warn"
          title={unreadCopy.unread}
          actions={[{ title: unreadCopy.tryAgain, onPress: onReadAgain }]}
        />
      ) : (
        <RowGroup>
          <ActivityRowSkeleton rows={5} />
        </RowGroup>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  list: { gap: space[24] },
  group: { gap: space[8] },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
})
