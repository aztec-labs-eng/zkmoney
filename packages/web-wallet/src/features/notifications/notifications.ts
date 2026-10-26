/**
 * The active account's bell: its notification state and events under the account's namespace,
 * opened again when the account or the database changes. Opening it starts the one writer that
 * stamps each new entry, over the records the entries are read from.
 */
import {
  bestEffort,
  bootPriority,
  createNotifications,
  derived,
  legacyRecords,
  memoryStore,
  reorgEvent,
  switched,
  watchNotifications,
  type BootReader,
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
import { walletIdentity } from "../identity/walletIdentity"
import { getPendingStore } from "../onboarding/webRegistration"
import { flowCopy } from "../operations/operationCopy"
import { listsEnding } from "../operations/operationEntries"
import { endedOperations, runningOperations } from "../operations/operations"

let open:
  | { generation: number; scope: string | null; notifications: Notifications; stop: () => void }
  | undefined
/** Account stores load once per page: another account gets no writer before the page reloads. */
let pageScope: string | null = null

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
        : Promise.resolve(void getNotifications()),
  }
  pageScope ??= scope
  if (scope === null || scope === pageScope)
    opened.stop = watchNotifications(notificationSources(), wallClock, writer)
  return notifications
}

/** Where the reorg monitor's outcomes go. */
export function recordReorgOutcome(outcome: ConfirmationOutcome): void {
  const notifications = getNotifications()
  const event = reorgEvent(outcome, Date.now(), notifications.has)
  if (event) void bestEffort("unknown", notifications.record(event))
}

let sources: ReadonlyStore<NotificationSources> | undefined

/** Whether `reader`'s boot stage was reached, or its bounded wait gave up, since this call. */
function bootStage(reader: BootReader): ReadonlyStore<boolean> {
  const reached = memoryStore(false)
  void bootPriority.whenReady(reader).then(() => reached.set(true))
  return reached.readonly
}

/** The records the bell's entries are read from. */
export function notificationSources(): ReadonlyStore<NotificationSources> {
  return (sources ??= derived(
    [
      feedSources(),
      legacyRecords(getPendingStore()),
      walletIdentity(),
      endedOperations,
      runningOperations,
      bootStage("notifications"),
    ] as const,
    (feed, registrations, identity, ended, running, started) => ({
      rows: feed.rows,
      oldVersionWithdrawals: feed.oldVersionWithdrawals,
      deposits: feed.deposits,
      withdrawals: feed.withdrawals,
      upgrades: feed.upgrades,
      processing: feed.processing,
      registrations: registrations.records,
      account: identity.value?.address,
      operations: {
        ended: ended.filter(listsEnding),
        // A sent withdrawal is already its own record's live row.
        running: running.filter(
          (op) => op.state !== "sent" || flowCopy(op.flow).outcome !== "record",
        ),
      },
      loaded:
        feed.deposits.hydrated &&
        feed.withdrawals.hydrated &&
        feed.upgrades.loaded &&
        registrations.hydrated &&
        identity.loaded &&
        started,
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
