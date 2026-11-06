import type { Database, Write } from "./database"
import { WalletError } from "./errors"
import { decodeRecord, encodeRecord, loadRecords, persistentStore } from "./persistentStore"
import type { RecordSet } from "./persistentStore"
import { isMoveSettled, moveTransition, recordQuote } from "./moveTransition"
import type { MoveEvent, MoveLimits, MoveRecord } from "./moveTransition"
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
const VERSION_KEY = "acct/meta/moves"

/** A version-1 record: the quote and the limits as the sdk returned them, whole. */
type MoveRecordV1 = Omit<MoveRecord, "observed"> & {
  observed?: { at: number; terms: MoveLimits }
}

/** A version-1 record kept at version 2: only the quote's figures, and the limits flat. */
function moveRecordFromV1({ quote, observed, ...rest }: MoveRecordV1): MoveRecord {
  return {
    ...rest,
    ...(quote ? { quote: recordQuote(quote) } : {}),
    ...(observed
      ? {
          observed: {
            at: observed.at,
            maxDeposit: observed.terms.maxDeposit,
            maxRedeem: observed.terms.maxRedeem,
          },
        }
      : {}),
  }
}

/** Moves are funds in flight and the chain gives no quote back: each record carries over. */
async function migrate(db: Database, from: number | undefined, w: Write): Promise<void> {
  if (from === undefined) return
  if (from !== 1) throw new WalletError("invariant", `moves: unknown version ${from}`)
  for (const [key, raw] of await db.range(`${PREFIX}/`)) {
    w.put(key, encodeRecord(moveRecordFromV1(decodeRecord(raw) as MoveRecordV1)))
  }
}

/**
 * A retired rollup's move records, at version 2 whichever version its store saved; none where its
 * store never opened.
 */
export function storedMoves(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): MoveRecord[] {
  const version = db.get(VERSION_KEY)
  if (version === null || version === undefined) return []
  // An open that stopped mid-build had already rewritten the records.
  const v1 = version === "1" && !db.get(`${VERSION_KEY}.build`)
  return db.keys(`${PREFIX}/`).flatMap((key) => {
    const raw = db.get(key)
    if (raw === null || raw === undefined) return []
    const record = decodeRecord(raw) as MoveRecordV1
    return [v1 ? moveRecordFromV1(record) : (record as MoveRecord)]
  })
}

export function createMoveStore({ db, now = Date.now }: MoveStoreDeps): MoveStore {
  const store = persistentStore<MoveRecord, "featureId" | "open">(db, {
    prefix: PREFIX,
    version: 2,
    id: (record) => record.id,
    migrate: (from, w) => migrate(db, from, w),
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
