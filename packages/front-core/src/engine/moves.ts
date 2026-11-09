import { migrateMoves } from "../storageMigrations/moves"
import type { Database, Write } from "./database"
import { isMoveSettled, moveTransition, type MoveEvent, type MoveRecord } from "./moveTransition"
import { loadRecords, persistentStore, type RecordSet } from "./persistentStore"
import type { ReadonlyStore } from "./store"

/**
 * The account's moves, one record each, changed only through `moveTransition`. A write without `w`
 * commits on its own; with one, it joins that transaction, so a move commits with its cursor.
 * A write with `w` before `ready` resolves throws `invariant`, so await `ready` first.
 */
export interface MoveStore {
  readonly ready: Promise<void>
  /** Every saved move. */
  readonly view: ReadonlyStore<RecordSet<MoveRecord>>
  get(id: string, w?: Write): Promise<MoveRecord | undefined>
  /** The record when `event` changed it. */
  apply(id: string, event: MoveEvent, w?: Write): Promise<MoveRecord | undefined>
  /** Every move not settled, read once; rejects when the read fails. */
  open(): Promise<readonly MoveRecord[]>
}

const PREFIX = "acct/moves"

export function createMoveStore(db: Database): MoveStore {
  const store = persistentStore<MoveRecord>(db, {
    prefix: PREFIX,
    version: 2,
    id: (record) => record.id,
    migrate: (from, w) => migrateMoves(from, w, { db, prefix: PREFIX }),
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    get: (id, w) => store.get(id, w),
    apply: (id, event, w) => store.apply(id, (record) => moveTransition(record, event), w),
    open: async () => (await loadRecords(store.view)).filter((record) => !isMoveSettled(record)),
  }
}
