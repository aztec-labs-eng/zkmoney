import type { Database, Write } from "../store/database"
import type { OperationRecord } from "../operations/operationTransition"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { memoryStore, type ReadonlyStore } from "../store/store"

/**
 * A payment request this account opened for a flip. Its request row in `requests` matches an ordinary payment; this
 * record is what Games lists, and its link is the only way back to the flip.
 */
export interface FlipRequestRecord {
  /** The request's id, 0x-hex; the record key. */
  requestId: string
  /** The request link's full fragment: the flip screen opens on it. */
  fragment: string
  /** The link to share. */
  url: string
  /** What the request asks for, in base units, as a decimal string. */
  amountAtomic: string
  /** The FlipRequest class the link names. */
  classId: string
  /** The operation that opened the flip. */
  operationId?: string
  createdAt: number
}

/** The flip requests this account opened, saved before each opening batch is sent. */
export interface FlipRequests {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<FlipRequestRecord>>
  put(record: FlipRequestRecord, w?: Write): Promise<void>
}

/** A visitor's flip requests: none. */
export const NO_FLIP_REQUESTS = memoryStore<RecordSet<FlipRequestRecord>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** A flip request on the account's list. */
export interface FlipRequestRow {
  record: FlipRequestRecord
  /** Its class is the one this build opens flips with; an older class's flip does not open here. */
  current: boolean
  /** Its opening batch is still proving or waiting on the chain. */
  opening: boolean
}

/**
 * The account's flip requests, newest first, each against `classId`, the class this build opens flips with. A request
 * whose opening failed never opted in, and is left off.
 */
export function flipRequestRows(
  requests: RecordSet<FlipRequestRecord>,
  operations: RecordSet<OperationRecord>,
  classId: string,
): FlipRequestRow[] {
  const states = new Map(operations.records.map((op) => [op.operationId, op.state]))
  const stateOf = ({ operationId }: FlipRequestRecord) =>
    operationId === undefined ? undefined : states.get(operationId)
  return requests.records
    .filter((record) => stateOf(record) !== "failed")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((record) => ({
      record,
      current: record.classId.toLowerCase() === classId.toLowerCase(),
      opening: stateOf(record) === "local" || stateOf(record) === "sent",
    }))
}

export function createFlipRequests({ db }: { db: Database }): FlipRequests {
  const store = persistentStore<FlipRequestRecord>(db, {
    prefix: "acct/flipRequests",
    version: 1,
    id: (record) => record.requestId,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
