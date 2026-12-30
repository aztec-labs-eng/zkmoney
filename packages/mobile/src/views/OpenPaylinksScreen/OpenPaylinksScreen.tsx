import type { ActivityEntry, ActivityItem, EngineActivity } from "@obsidion/mobile-engine/protocol"
import copy from "@obsidion/wallet-features/activity/PaylinksScreen/PaylinksScreen.copy"
import rowCopy from "@obsidion/wallet-features/activityRow.copy"
import {
  ActivityRowSkeleton,
  EmptyState,
  RowGroup,
  ScreenHeader,
  TextButton,
  type ActivityRowAction,
} from "@obsidion/mobile-ds"
import { openItems } from "../../logic/activity/activity"
import { ActivityItemRow, shareAction } from "../ActivityItemRow/ActivityItemRow"
import { copy as own } from "./OpenPaylinksScreen.copy"

/**
 * The paylinks the account made that still hold their money, as the web's Paylinks page lists them,
 * each with its cancel and its link. The app takes back no expired one: that needs the web wallet.
 */
export function OpenPaylinksScreen({
  activity,
  onNew,
  onOpen,
  onCancel,
  onBack,
}: {
  activity?: EngineActivity
  onNew(): void
  onOpen(item: ActivityItem): void
  /** Opens the question before a paylink is cancelled. */
  onCancel(item: ActivityItem): void
  onBack(): void
}) {
  const links = openItems(activity, "paylinks")
  const now = Date.now()
  const actions = (item: ActivityEntry): ActivityRowAction[] => [
    ...(item.kind === "paylink" && item.cancellable
      ? [{ title: rowCopy.action.cancelLink, onPress: () => onCancel(item) }]
      : []),
    ...shareAction(item),
  ]
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={own.back} onBack={onBack}>
        <TextButton label={copy.newPaylink} icon="plus-line" onPress={onNew} />
      </ScreenHeader>
      {!activity?.complete ? (
        <RowGroup>
          <ActivityRowSkeleton rows={2} />
        </RowGroup>
      ) : links.length === 0 ? (
        <EmptyState icon="link" title={copy.emptyTitle} body={copy.emptyBody} />
      ) : (
        <RowGroup>
          {links.map((item) => (
            <ActivityItemRow
              key={item.id}
              item={item}
              now={now}
              dated
              actions={actions(item)}
              onOpen={onOpen}
            />
          ))}
        </RowGroup>
      )}
    </>
  )
}
