// hermes-check: skipped until S9 -- ZKM-2271
/** What the account's bell reads. */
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
  WalletNews,
} from "@obsidion/front-core/headless"
import { flowCopy } from "../operations/operationCopy"
import { listsEnding } from "../operations/operationEntries"

/** The bell's starting point: an entry the replayed history lists before it never toasts. */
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

/** The bell's entries read off a row or link: a receive by its time, a claim by its claim time. */
const ROW_ENTRIES = ["transfer:receive:", "paylink:claimed:"]

/** What the bell reads off activity and the links. */
export type BellRows = RecordSet<Transaction> & { links: readonly PaylinkRecord[] }

const UNREAD_ROWS: BellRows = { records: [], links: [], loaded: false, failed: false }

/**
 * The activity rows and links the bell reads: receives from 24 hours before its oldest unread one,
 * which settled within the window of when it first showed, and the links claimed since then or
 * still in escrow. The range is set once the unread notifications load.
 */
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

const NO_NEWS: ReadonlyStore<readonly WalletNews[]> = memoryStore<readonly WalletNews[]>(
  [],
).readonly

/**
 * The records the bell's entries are read from: `rows` are the activity rows and links read,
 * `requests` hold the requests the account's contacts made of it, `contacts` say whose it lists,
 * and `news` what is new in the wallet.
 */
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
  news: ReadonlyStore<readonly WalletNews[]> = NO_NEWS,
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
      news,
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
      news,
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
      // Newest first: the bell speaks for the account's latest registration.
      registrations: [...registrations.records].sort((a, b) => b.startTime - a.startTime),
      requests: requestRecords,
      // As in Activity: without a current read of the contacts, a requester can be classed wrongly.
      contactTags:
        directory.hydrated && !directory.failed
          ? approvedContactTags(directory.contacts)
          : new Set<string>(),
      account: identity.value?.address,
      previousAccount,
      bugReports: bugReports.records,
      news,
      operations: {
        ended: ended.filter(listsEnding),
        // A sent withdrawal is already its own record's live row.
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
        // A fixed report rings whatever its age, so a failed read only delays it and holds no toast.
        (bugReports.loaded || bugReports.failed) &&
        identity.loaded &&
        started,
    }),
  )
}

/** What one bell renders from: the entries' records, their stamps and events, and the clock. */
export interface Bell {
  sources: NotificationSources
  state: ReadonlyMap<string, NotificationState>
  events: ReadonlyMap<string, NotificationEvent>
  /** Ids the writer found or gave a state row, loaded or not. */
  stamped: ReadonlySet<string>
  now: number
}

/**
 * What the bell shows: the sources with the pricing that values upgrade runs. Only the bell reads
 * the pricing, so the stamping writer keeps no price poll alive.
 */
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
