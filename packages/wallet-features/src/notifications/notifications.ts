// hermes-check: skipped until S9 -- ZKM-2271
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  NOTIFICATION_WINDOW_MS,
  approvedContactTags,
  timeKey,
  derived,
  liveStore,
  memoryStore,
  mergedRows,
} from "@obsidion/front-core/headless"
import type {
  After,
  BugReport,
  ContactDirectory,
  FeedBase,
  Milestones,
  NotificationEvent,
  Notifications,
  Operations,
  NotificationSources,
  NotificationState,
  PaylinkRecord,
  PreviousMove,
  Paylinks,
  ReadonlyStore,
  PendingRegistrationRecord,
  RecordSet,
  Requests,
  Sourced,
  Transfers,
  WalletIdentity,
  Transaction,
  UpgradePricing,
} from "@obsidion/front-core/headless"
import { flowCopy } from "../operations/operationCopy"
import { listsEnding } from "../operations/operationEntries"

const BELL_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
}

function waitsOver(milestones: Pick<Milestones, "after">, after: After): ReadonlyStore<boolean> {
  const over = memoryStore(false)
  void milestones.after(after).then((ended) => ended && over.set(true))
  return over.readonly
}

const ROW_ENTRIES = ["transfer:receive:", "paylink:claimed:"]

export type BellRows = RecordSet<Transaction> & { links: readonly PaylinkRecord[] }

const UNREAD_ROWS: BellRows = { records: [], links: [], loaded: false, failed: false }

export function bellRows(
  transfers: Pick<Transfers, "where">,
  paylinks: Pick<Paylinks, "where">,
  notifications: Pick<Notifications, "unread">,
  open: ReadonlyStore<RecordSet<PaylinkRecord>>,
  now: () => number,
): ReadonlyStore<BellRows> {
  return liveStore(UNREAD_ROWS, {
    whileSubscribed(set) {
      let rows: ReadonlyStore<BellRows> | undefined
      const offs: (() => void)[] = []
      const settle = () => {
        if (rows) return set(rows.get())
        const unread = notifications.unread.get()
        if (unread.failed) return set({ ...UNREAD_ROWS, failed: true })
        if (!unread.loaded) return
        let since = now()
        for (const { id, state } of unread.records) {
          if (state && ROW_ENTRIES.some((prefix) => id.startsWith(prefix)))
            since = Math.min(since, state.firstSeenAt)
        }
        const after = timeKey(since - NOTIFICATION_WINDOW_MS)
        const links = mergedRows([open, paylinks.where("claimed", { after })])
        rows = derived([transfers.where("time", { after }), links] as const, (rows, links) => ({
          ...rows,
          links: links.records,
          loaded: rows.loaded && links.loaded,
          failed: rows.failed || links.failed,
        }))
        offs.push(rows.subscribe(settle))
        settle()
      }
      offs.push(notifications.unread.subscribe(settle))
      settle()
      return () => {
        offs.forEach((stop) => stop())
        set(UNREAD_ROWS)
      }
    },
  })
}

export function notificationSources(
  feed: ReadonlyStore<FeedBase>,
  rows: ReadonlyStore<BellRows>,
  identity: ReadonlyStore<Sourced<WalletIdentity | null>>,
  milestones: Pick<Milestones, "after">,
  registrationRecords: ReadonlyStore<RecordSet<PendingRegistrationRecord>>,
  operations: Pick<Operations, "ended" | "running">,
  previousAccount: ReadonlyStore<string | undefined>,
  previousMove: ReadonlyStore<PreviousMove | undefined | "unread">,
  requests: Pick<Requests, "view" | "loaded">,
  contacts: ReadonlyStore<ContactDirectory>,
  bugReports: ReadonlyStore<RecordSet<BugReport>>,
): ReadonlyStore<NotificationSources> {
  return derived(
    [
      feed,
      rows,
      registrationRecords,
      identity,
      operations.ended,
      operations.running,
      waitsOver(milestones, BELL_AFTER),
      previousAccount,
      previousMove,
      requests.view,
      requests.loaded,
      contacts,
      bugReports,
    ] as const,
    (
      feed,
      rows,
      registrations,
      identity,
      ended,
      running,
      started,
      previousAccount,
      previousMove,
      requestRecords,
      requestsLoaded,
      directory,
      bugReports,
    ) => ({
      rows: rows.records,
      links: rows.links,
      oldVersionWithdrawals: feed.oldVersionWithdrawals,
      rotations: feed.rotations,
      ...(previousMove !== "unread" && { previousMove }),
      deposits: feed.deposits,
      withdrawals: feed.withdrawals,
      bridgeIns: feed.bridgeIns,
      upgrades: feed.upgrades,
      moves: feed.moves.records,
      processing: feed.processing,
      registrations: [...registrations.records].sort((a, b) => b.startTime - a.startTime),
      requests: requestRecords,
      contactTags:
        directory.hydrated && !directory.failed
          ? approvedContactTags(directory.contacts)
          : new Set<string>(),
      account: identity.value?.address,
      previousAccount,
      bugReports: bugReports.records,
      operations: {
        ended: ended.filter(listsEnding),
        running: running.filter(
          (op) => op.state !== "sent" || flowCopy(op.flow).outcome !== "record",
        ),
        records: feed.operations.records,
      },
      loaded:
        rows.loaded &&
        !rows.failed &&
        feed.deposits.loaded &&
        !feed.deposits.failed &&
        feed.withdrawals.hydrated &&
        feed.bridgeIns.hydrated &&
        feed.upgrades.loaded &&
        (feed.rotations !== "unread" || feed.rotationsFailed === true) &&
        previousMove !== "unread" &&
        registrations.loaded &&
        !registrations.failed &&
        requestsLoaded &&
        (directory.hydrated || directory.failed) &&
        (bugReports.loaded || bugReports.failed) &&
        identity.loaded &&
        started,
    }),
  )
}

export interface Bell {
  sources: NotificationSources
  state: ReadonlyMap<string, NotificationState>
  events: ReadonlyMap<string, NotificationEvent>
  stamped: ReadonlySet<string>
  now: number
}

export function bell(
  sources: ReadonlyStore<NotificationSources>,
  pricing: ReadonlyStore<UpgradePricing>,
  notifications: Notifications,
  wallClock: ReadonlyStore<number>,
): ReadonlyStore<Bell> {
  return derived(
    [
      sources,
      pricing,
      notifications.state,
      notifications.events,
      notifications.stamped,
      wallClock,
    ] as const,
    (sources, upgradePricing, state, events, stamped, now) => ({
      sources: { ...sources, upgradePricing },
      state,
      events,
      stamped,
      now,
    }),
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    bell: ReadonlyStore<Bell>
  }
}
