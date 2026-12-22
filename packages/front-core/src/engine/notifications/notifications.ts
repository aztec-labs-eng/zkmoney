import type { Database, Write } from "../store/database"
import { loadRecords, persistentStore, timeKey, type RecordSet } from "../store/persistentStore"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { migrateNotifications } from "../../storageMigrations/notifications"

export const NOTIFICATION_WINDOW_MS = 24 * 60 * 60 * 1000

export const NOTIFICATION_LIMIT = 200

export interface NotificationState {
  id: string
  firstSeenAt: number
  readAt?: number
  dismissedAt?: number
}

export type ResidualItem =
  | { kind: "balance"; amount: bigint; stranded: "small" | "frozen" }
  | { kind: "other"; amount: bigint }
  | { kind: "awaiting" | "awaitingFeature"; amount?: bigint; deposits: number }
  | {
      kind: "unclaimed" | "transit" | "waiting" | "link" | "unverified"
      count: number
      amount?: bigint
    }
  | { kind: "locked"; count: number; amount?: bigint; until: number }

export type UpgradeStop = "failed" | "needsApproval" | "needsAttention" | "paused"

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
  | {
      kind: "backupAddEnded"
      data: { step: 2 | 3 | 4; outcome: "protected" | "stopped"; endedAt: number }
    }
)

export interface Stampable {
  id: string
  pending?: boolean
  settledAt?: number
  seenWith?: string
}

export const isOld = (entry: Stampable, known: (id: string) => boolean, now: number) =>
  entry.settledAt !== undefined &&
  entry.settledAt < now - NOTIFICATION_WINDOW_MS &&
  !(entry.seenWith && known(entry.seenWith))

export interface NotificationRecord {
  id: string
  state?: NotificationState
  event?: NotificationEvent
}

export type NotificationChange =
  | { type: "listed"; at: number; old: boolean }
  | { type: "read"; at: number }
  | { type: "dismissed"; at: number }
  | { type: "recorded"; event: NotificationEvent }
  | { type: "reported"; event: NotificationEvent }
  | { type: "retracted" }
  | { type: "retired"; listed: boolean }
  | { type: "capped"; listed: boolean }

export const dataKey = (data: unknown) =>
  JSON.stringify(data, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v))
const sameData = (a: unknown, b: unknown) => dataKey(a) === dataKey(b)

const arrived = (id: string, event: NotificationEvent, state?: NotificationState) =>
  state
    ? { id, state, event: { ...event, at: state.firstSeenAt } }
    : { id, state: { id, firstSeenAt: event.at }, event }

export function notificationTransition(
  record: NotificationRecord,
  change: NotificationChange,
): NotificationRecord | undefined {
  const { id, state, event } = record
  switch (change.type) {
    case "listed":
      if (state || change.old) return undefined
      return { ...record, state: { id, firstSeenAt: change.at } }
    case "read":
      if (!state || state.readAt !== undefined) return undefined
      return { ...record, state: { ...state, readAt: change.at } }
    case "dismissed":
      if (!state || state.dismissedAt !== undefined) return undefined
      return {
        ...record,
        state: { ...state, readAt: state.readAt ?? change.at, dismissedAt: change.at },
      }
    case "recorded":
      if (event) return undefined
      return arrived(id, change.event, state)
    case "reported": {
      if (event && sameData(event.data, change.event.data)) return undefined
      if (state?.dismissedAt === undefined) {
        return event ? { ...record, event: change.event } : arrived(id, change.event, state)
      }
      const { dismissedAt, ...shown } = state
      return event ? { id, state: shown, event: change.event } : arrived(id, change.event, shown)
    }
    case "retracted":
      return state || event ? { id } : undefined
    case "retired":
      return state && !change.listed ? { id } : undefined
    case "capped":
      return state?.readAt !== undefined && !change.listed ? { id } : undefined
  }
}

export interface Notifications {
  readonly state: ReadonlyStore<ReadonlyMap<string, NotificationState>>
  readonly events: ReadonlyStore<ReadonlyMap<string, NotificationEvent>>
  readonly unread: ReadonlyStore<RecordSet<NotificationRecord>>
  readonly stamped: ReadonlyStore<ReadonlySet<string>>
  readonly ready: Promise<void>
  has(id: string): Promise<boolean>
  markRead(ids: readonly string[], at?: number): Promise<void>
  dismiss(ids: readonly string[], at?: number): Promise<void>
  record(event: NotificationEvent): Promise<void>
  report(event: NotificationEvent): Promise<void>
  retract(id: string): Promise<void>
  observe(
    listed: readonly Stampable[],
    retired: readonly string[],
    now: number,
    complete: boolean,
  ): Promise<void>
}

const PREFIX = "acct/notifications"
const UNREAD = "1"

export function createNotifications({
  db,
  now,
}: {
  db: Database
  now: () => number
}): Notifications {
  const store = persistentStore<NotificationRecord, "seen" | "unread">(db, {
    prefix: PREFIX,
    version: 1,
    id: (record) => record.id,
    migrate: (from, w) => migrateNotifications(from, w, { db, prefix: PREFIX }),
    indexes: {
      seen: (record) => {
        const times = [record.state?.firstSeenAt, record.event?.at].filter(
          (at): at is number => at !== undefined,
        )
        return times.length === 0 ? [] : [timeKey(Math.max(...times))]
      },
      unread: (record) => (record.state && record.state.readAt === undefined ? [UNREAD] : []),
    },
    load: { index: "unread", key: UNREAD },
  })
  const recent = store.where("seen", { after: timeKey(now() - NOTIFICATION_WINDOW_MS) })
  const loaded = derived([store.view, recent] as const, (unread, recent) => {
    const byId = new Map<string, NotificationRecord>()
    for (const record of [...recent.records, ...unread.records]) byId.set(record.id, record)
    return [...byId.values()]
  })
  const state = derived([loaded], (records) => {
    const map = new Map<string, NotificationState>()
    for (const { id, state } of records) if (state) map.set(id, state)
    return map as ReadonlyMap<string, NotificationState>
  })
  const events = derived([loaded], (records) => {
    const map = new Map<string, NotificationEvent>()
    for (const { id, event } of records) if (event) map.set(id, event)
    return map as ReadonlyMap<string, NotificationEvent>
  })
  const stamped = memoryStore<ReadonlySet<string>>(new Set())
  let capped = false

  const writing = async <T>(fn: (w: Write) => Promise<T>): Promise<T> => {
    await store.ready
    return db.write(fn)
  }
  const change = async (w: Write, id: string, next: NotificationChange) => {
    const current = (await store.get(id, w)) ?? { id }
    const after = notificationTransition(current, next)
    if (!after) return current
    if (after.state || after.event) await store.put(after, w)
    else await store.remove(id, w)
    return after
  }
  const each = (ids: readonly string[], next: NotificationChange) =>
    writing(async (w) => {
      for (const id of ids) await change(w, id, next)
    })

  return {
    state,
    events,
    unread: store.view,
    stamped: stamped.readonly,
    ready: store.ready,
    has: async (id) => !!(await store.get(id))?.event,
    markRead: (ids, at = now()) => each(ids, { type: "read", at }),
    dismiss: (ids, at = now()) => each(ids, { type: "dismissed", at }),
    record: (event) => each([event.id], { type: "recorded", event }),
    report: (event) => each([event.id], { type: "reported", event }),
    retract: (id) => each([id], { type: "retracted" }),
    async observe(listed, retired, now, complete) {
      let trimmed = false
      const seen = await writing(async (w) => {
        const live = new Set(listed.map((entry) => entry.id))
        for (const id of retired) await change(w, id, { type: "retired", listed: live.has(id) })
        const shown = new Set<string>()
        const known = async (id: string) => shown.has(id) || !!(await store.get(id, w))?.state
        for (const entry of listed) {
          const seenWith = entry.seenWith !== undefined && (await known(entry.seenWith))
          const old = isOld(entry, () => seenWith, now)
          if ((await change(w, entry.id, { type: "listed", at: now, old })).state)
            shown.add(entry.id)
        }
        if (!complete || capped) return shown
        trimmed = true
        const saved = await loadRecords(store.where("seen", {}))
        const ids = new Set([...saved.map((record) => record.id), ...live])
        const current = await Promise.all([...ids].map((id) => store.get(id, w)))
        const rows = current.flatMap((record) => (record?.state ? [record] : []))
        let over = rows.length - NOTIFICATION_LIMIT
        const oldest = rows
          .filter((record) => !record.event && !live.has(record.id))
          .map((record) => record.state!)
          .sort((a, b) => a.firstSeenAt - b.firstSeenAt)
        for (const row of oldest) {
          if (over <= 0) break
          if (!(await change(w, row.id, { type: "capped", listed: false })).state) over--
        }
        return shown
      })
      if (trimmed) capped = true
      stamped.set(new Set([...stamped.get(), ...seen]))
    },
  }
}
