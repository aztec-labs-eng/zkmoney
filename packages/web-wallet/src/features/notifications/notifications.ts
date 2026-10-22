/**
 * The active account's bell: its notification state and events under the account's namespace,
 * opened again when the account or the database changes. Opening it starts the one writer that
 * stamps each new entry, over the records the entries are read from.
 */
import {
  claimedNotificationId,
  createNotifications,
  derived,
  globalEventEmitter,
  legacyRecords,
  reorgEvent,
  switched,
  watchNotifications,
  type ConfirmationOutcome,
  type NotificationEvent,
  type Notifications,
  type NotificationSources,
  type NotificationState,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { wallClock } from "../../lib/clock"
import { getAccountKv } from "../../platform/storage/activity"
import { getActiveStorageId, onActiveStorageIdChange } from "../../platform/storage/activeStorage"
import { walletStoreGeneration } from "../../platform/storage/walletStorage"
import { feedSources } from "../../ui/activity/feedSources"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { getPendingStore } from "../onboarding/webRegistration"
import { flowCopy } from "../operations/operationCopy"
import { listsEnding } from "../operations/operationEntries"
import { endedOperations, runningOperations } from "../operations/operations"

let open:
  | { generation: number; scope: string | null; notifications: Notifications; stop: () => void }
  | undefined

export function getNotifications(): Notifications {
  const generation = walletStoreGeneration()
  const scope = getActiveStorageId()
  if (open?.generation === generation && open.scope === scope) return open.notifications
  open?.stop()
  const notifications = createNotifications(getAccountKv())
  const opened: NonNullable<typeof open> = { generation, scope, notifications, stop: () => {} }
  open = opened
  // A write that finds another account or database open hands over to that one's writer.
  const writer: Notifications = {
    ...notifications,
    observe: (...args) =>
      walletStoreGeneration() === generation && getActiveStorageId() === scope
        ? notifications.observe(...args)
        : void getNotifications(),
  }
  opened.stop = watchNotifications(notificationSources(), wallClock, writer)
  watchClaimReversals()
  return notifications
}

let reversals = false

/** A reorg that reverts a claim the bell announced says so once. */
function watchClaimReversals(): void {
  if (reversals) return
  reversals = true
  globalEventEmitter.onPaylinkClaimDemoted(({ txHash }) => {
    const notifications = getNotifications()
    if (!notifications.has(claimedNotificationId(txHash))) return
    notifications.record({
      id: `paylink:claim-reversed:${txHash.toLowerCase()}`,
      at: Date.now(),
      kind: "claimReversed",
      data: { txHash },
    })
  })
}

/** Where the reorg monitor's outcomes go. */
export function recordReorgOutcome(outcome: ConfirmationOutcome): void {
  const event = reorgEvent(outcome, Date.now())
  if (event) getNotifications().record(event)
}

let sources: ReadonlyStore<NotificationSources> | undefined

/** The records the bell's entries are read from. */
export function notificationSources(): ReadonlyStore<NotificationSources> {
  return (sources ??= derived(
    [
      feedSources(),
      legacyRecords(getPendingStore()),
      endedOperations,
      runningOperations,
    ] as const,
    (feed, registrations, ended, running) => ({
      rows: feed.rows,
      oldVersionWithdrawals: feed.oldVersionWithdrawals,
      deposits: feed.deposits,
      withdrawals: feed.withdrawals,
      upgrades: feed.upgrades,
      processing: feed.processing,
      registrations: registrations.records,
      account: loadWalletIdentity()?.address,
      operations: {
        ended: ended.filter(listsEnding),
        // A sent withdrawal is already its own record's live row.
        running: running.filter(
          (op) => op.state !== "sent" || flowCopy(op.flow).outcome !== "record",
        ),
      },
    }),
  ))
}

const current: ReadonlyStore<Notifications> = {
  get: getNotifications,
  subscribe: onActiveStorageIdChange,
}

/** The active account's notification state and events. */
export const notificationRecords: ReadonlyStore<{
  state: ReadonlyMap<string, NotificationState>
  events: ReadonlyMap<string, NotificationEvent>
}> = derived(
  [switched(current, (n) => n.state), switched(current, (n) => n.events)] as const,
  (state, events) => ({ state, events }),
)
