import { persistentStore } from "./persistentStore"
import { bestEffort } from "./errors"
import type { KvStore } from "./kv"
import { legacyNotificationEvents, legacyNotificationState } from "./notificationsLegacy"
import { batch, type ReadonlyStore } from "./store"

/** How long after its record settles an entry still rings when first seen; older ones never show. */
export const NOTIFICATION_WINDOW_MS = 24 * 60 * 60 * 1000

/** How many state rows, and how many events, are kept. Unread and pending rows are never dropped. */
export const NOTIFICATION_LIMIT = 200

/** What the user did with a bell entry. An entry is listed only once it has a row here. */
export interface NotificationState {
  id: string
  firstSeenAt: number
  readAt?: number
  dismissedAt?: number
}

/** One kind of funds left on a retired version. Amounts in base units at the default decimals. */
export type ResidualItem =
  | { kind: "balance"; amount: bigint; stranded: "small" | "frozen" }
  | { kind: "other"; amount: bigint }
  /** A waiting source's balance, when it has one, and its unclaimed deposits, which wait with it. */
  | { kind: "awaiting" | "awaitingFeature"; amount?: bigint; deposits: number }
  | {
      kind: "unclaimed" | "transit" | "waiting" | "link" | "unverified"
      count: number
      amount?: bigint
    }
  /** `until`: the latest claim window's end, unix seconds. */
  | { kind: "locked"; count: number; amount?: bigint; until: number }

/** Why a stopped upgrade waits for the user. */
export type UpgradeStop = "failed" | "needsApproval" | "needsAttention" | "paused"

/** A fact the bell reports that no record holds. */
export type NotificationEvent = { id: string; at: number } & (
  | {
      kind: "reorg"
      data: {
        outcome: "failed" | "reconfirmed"
        txHash: string
        incoming?: boolean
        withdrawal?: boolean
      }
    }
  | { kind: "contactAdded"; data: { address: string; contactId: string; tag?: string } }
  | { kind: "claimReversed"; data: { txHash: string } }
  | { kind: "reclaimable"; data: { txHash: string } }
  | { kind: "migrationResiduals"; data: { items: ResidualItem[] } }
  | { kind: "migrationRun"; data: { stop: UpgradeStop } }
)

/** An entry the writer sees, as `deriveNotifications` lists it. */
export interface Stampable {
  id: string
  pending?: boolean
  /** When its record settled. Unset: it rings whenever first seen. */
  settledAt?: number
  /** It rings whatever its age once this id has been seen. */
  seenWith?: string
}

export interface Notifications {
  readonly state: ReadonlyStore<ReadonlyMap<string, NotificationState>>
  readonly events: ReadonlyStore<ReadonlyMap<string, NotificationEvent>>
  readonly ready: Promise<void>
  /** A state row or an event holds this id. */
  has(id: string): boolean
  markRead(ids: readonly string[], at?: number): void
  dismiss(ids: readonly string[], at?: number): void
  /** Fire-once: an event under a known id is left as it is. */
  record(event: NotificationEvent): void
  /**
   * The latest word on an id: unchanged data keeps its time. Changed data takes the new time and
   * brings back a dismissed entry, still read.
   */
  report(event: NotificationEvent): void
  /** Forgets the id, so a later report rings anew. */
  retract(id: string): void
  /**
   * The one writer of `firstSeenAt`: stamps every listed id first seen within its window, forgets
   * `retired`, and keeps the limits.
   */
  observe(listed: readonly Stampable[], retired: readonly string[], now: number): void
}

const bigints = (_key: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v)
const sameData = (a: unknown, b: unknown) =>
  JSON.stringify(a, bigints) === JSON.stringify(b, bigints)

export function createNotifications(kv: KvStore): Notifications {
  const state = persistentStore<NotificationState>(kv, {
    scope: "acct",
    name: "notificationState",
    version: 1,
    kind: "authoritative",
    migrate: (from, saved, kv) => {
      if (from !== undefined) throw new Error(`notificationState: unknown version ${from}`)
      const records = legacyNotificationState(kv)
      for (const [id, row] of saved) records.push([id, row as NotificationState])
      return { records }
    },
  })
  const events = persistentStore<NotificationEvent>(kv, {
    scope: "acct",
    name: "notificationEvents",
    version: 1,
    kind: "authoritative",
    migrate: (from, saved, kv) => {
      if (from !== undefined) throw new Error(`notificationEvents: unknown version ${from}`)
      const records = legacyNotificationEvents(kv)
      for (const [id, row] of saved) records.push([id, row as NotificationEvent])
      return { records }
    },
  })

  const patch = (ids: readonly string[], change: (row: NotificationState) => NotificationState) => {
    for (const id of ids) {
      const row = state.get(id)
      if (row) state.put(id, change(row))
    }
  }
  /** One sqlite transaction and one notification for every write `write` makes. */
  const together = (write: () => void) =>
    void bestEffort(
      "unknown",
      kv.batch(() => batch(write)),
    )
  const forget = (id: string) => {
    state.remove(id)
    events.remove(id)
  }

  /** Drops the oldest read rows past the limit, events with their rows. */
  const keepLimits = (pending: ReadonlySet<string>) => {
    const rows = [...state.records.get().values()]
    if (rows.length > NOTIFICATION_LIMIT) {
      const spare = rows
        .filter((r) => r.readAt !== undefined && !pending.has(r.id))
        .sort((a, b) => a.firstSeenAt - b.firstSeenAt)
      for (const row of spare.slice(0, rows.length - NOTIFICATION_LIMIT)) forget(row.id)
    }
    const all = [...events.records.get().values()]
    if (all.length > NOTIFICATION_LIMIT) {
      const spare = all
        .filter((e) => state.get(e.id)?.readAt !== undefined)
        .sort((a, b) => a.at - b.at)
      for (const event of spare.slice(0, all.length - NOTIFICATION_LIMIT)) forget(event.id)
    }
  }

  return {
    state: state.records,
    events: events.records,
    ready: Promise.all([state.ready, events.ready]).then(() => undefined),
    has: (id) => !!state.get(id) || !!events.get(id),
    markRead: (ids, at = Date.now()) =>
      patch(ids, (row) => (row.readAt === undefined ? { ...row, readAt: at } : row)),
    dismiss: (ids, at = Date.now()) =>
      patch(ids, (row) =>
        row.dismissedAt === undefined ? { ...row, readAt: row.readAt ?? at, dismissedAt: at } : row,
      ),
    record(event) {
      if (!events.get(event.id)) events.put(event.id, event)
    },
    report(event) {
      const known = events.get(event.id)
      if (known && sameData(known.data, event.data)) return
      const row = state.get(event.id)
      // A row carried over without its event keeps its time and its dismissal.
      if (!known && row) return events.put(event.id, { ...event, at: row.firstSeenAt })
      events.put(event.id, event)
      if (row?.dismissedAt !== undefined) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { dismissedAt, ...shown } = row
        state.put(event.id, shown)
      }
    },
    retract: forget,
    observe: (listed, retired, now) =>
      together(() => {
        const live = new Set(listed.map((entry) => entry.id))
        for (const id of retired) if (!live.has(id)) state.remove(id)
        for (const entry of listed) {
          if (state.get(entry.id)) continue
          const old =
            entry.settledAt !== undefined &&
            entry.settledAt < now - NOTIFICATION_WINDOW_MS &&
            !(entry.seenWith && state.get(entry.seenWith))
          if (!old) state.put(entry.id, { id: entry.id, firstSeenAt: now })
        }
        keepLimits(new Set(listed.filter((entry) => entry.pending).map((entry) => entry.id)))
      }),
  }
}
