import type { Database, Write } from "./database"
import { loadRecords, persistentStore } from "./persistentStore"
import type { RecordSet } from "./persistentStore"
import { isMoveSettled, moveTransition } from "./moveTransition"
import type { MoveEvent, MoveRecord } from "./moveTransition"
import type { Loaded } from "./recordSource"
import { derived } from "./store"
import type { ReadonlyStore } from "./store"

export interface MoveStoreDeps {
  /** The account's database. */
  db: Database
  now?: () => number
}

/**
 * The account's moves, one record each, changed only through `moveTransition`. A
 * write without `w` commits on its own; with one, it joins that transaction.
 */
export interface MoveStore {
  /** Saved records, newest first; `hydrated` once they loaded. */
  readonly list: ReadonlyStore<Loaded<MoveRecord>>
  readonly ready: Promise<void>
  get(id: string, w?: Write): Promise<MoveRecord | undefined>
  /** The record when `event` changed it. */
  apply(id: string, event: MoveEvent, w?: Write): Promise<MoveRecord | undefined>
  /** Drops a move whose burn never went out. */
  remove(id: string, w?: Write): Promise<void>
  /** Every move not settled, read once. */
  open(): Promise<readonly MoveRecord[]>
  /** One holding's moves. */
  byHolding(featureId: string): ReadonlyStore<RecordSet<MoveRecord>>
}

const PREFIX = "acct/moves"

export function createMoveStore({ db, now = Date.now }: MoveStoreDeps): MoveStore {
  const store = persistentStore<MoveRecord, "featureId" | "open">(db, {
    prefix: PREFIX,
    version: 1,
    id: (record) => record.id,
    indexes: {
      featureId: (record) => [record.featureId],
      open: (record) => [isMoveSettled(record) ? "closed" : "open"],
    },
    load: "all",
  })
  const list = derived([store.view], ({ records, loaded, failed }) => ({
    records: [...records].sort((a, b) => b.startTime - a.startTime),
    hydrated: loaded && !failed,
  }))
  return {
    list,
    ready: store.ready,
    get: (id, w) => store.get(id, w),
    apply: (id, event, w) => store.apply(id, (record) => moveTransition(record, event, now()), w),
    remove: (id, w) => store.remove(id, w),
    open: () => loadRecords(store.query("open", "open")),
    byHolding: (featureId) => store.query("featureId", featureId),
  }
}
