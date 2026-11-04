import type { Database, Write } from "./database"
import { loadRecords, persistentStore } from "./persistentStore"
import type { RecordSet } from "./persistentStore"
import { isPositionMoveSettled, positionMoveTransition } from "./positionMoveTransition"
import type { PositionMoveEvent, PositionMoveRecord } from "./positionMoveTransition"
import type { Loaded } from "./recordSource"
import { derived } from "./store"
import type { ReadonlyStore } from "./store"

export interface PositionMovesDeps {
  /** The account's database. */
  db: Database
  now?: () => number
}

/**
 * The account's vault moves, one record each, changed only through `positionMoveTransition`. A
 * write without `w` commits on its own; with one, it joins that transaction.
 */
export interface PositionMoves {
  /** Saved records, newest first; `hydrated` once they loaded. */
  readonly list: ReadonlyStore<Loaded<PositionMoveRecord>>
  readonly ready: Promise<void>
  get(id: string, w?: Write): Promise<PositionMoveRecord | undefined>
  /** The record when `event` changed it. */
  apply(id: string, event: PositionMoveEvent, w?: Write): Promise<PositionMoveRecord | undefined>
  /** Every move not settled, read once. */
  open(): Promise<readonly PositionMoveRecord[]>
  /** One position's moves. */
  byPosition(featureId: string): ReadonlyStore<RecordSet<PositionMoveRecord>>
}

const PREFIX = "acct/positionMoves"

export function createPositionMoves({ db, now = Date.now }: PositionMovesDeps): PositionMoves {
  const store = persistentStore<PositionMoveRecord, "featureId" | "open">(db, {
    prefix: PREFIX,
    version: 1,
    id: (record) => record.id,
    indexes: {
      featureId: (record) => [record.featureId],
      open: (record) => [isPositionMoveSettled(record) ? "closed" : "open"],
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
    apply: (id, event, w) =>
      store.apply(id, (record) => positionMoveTransition(record, event, now()), w),
    open: () => loadRecords(store.query("open", "open")),
    byPosition: (featureId) => store.query("featureId", featureId),
  }
}
