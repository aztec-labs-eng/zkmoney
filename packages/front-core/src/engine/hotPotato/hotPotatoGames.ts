import type { Database } from "../store/database"
import type { OperationRecord } from "../operations/operationTransition"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { DoublerGameRecord, DoublerGames } from "../doubler/doublerGames"

/**
 * A hot potato game this account opened. It keeps what a doubler game's record keeps, the seed above all: the game's
 * secret, address and short link derive from it, and its opener needs them to find the game and cancel it. Build one
 * with `doublerGameRecord` and list them with `hotPotatoGameRows`; only the store is the game's own, so the two games'
 * lists never mix.
 */
export type HotPotatoGameRecord = DoublerGameRecord

/** The hot potato games this account opened, saved before each opening batch is sent. */
export type HotPotatoGames = DoublerGames

/** A hot potato game on the account's list. */
export interface HotPotatoGameRow {
  record: HotPotatoGameRecord
  /** True when the game's class matches the build's current hot potato class. */
  current: boolean
  /** Its opening batch is still proving or waiting on the chain. */
  opening: boolean
}

/**
 * The account's hot potato games, newest first, each checked against `classId`. A game whose opening failed holds
 * nothing, and is left off.
 */
export function hotPotatoGameRows(
  games: RecordSet<HotPotatoGameRecord>,
  operations: RecordSet<OperationRecord>,
  classId: string,
): HotPotatoGameRow[] {
  const states = new Map(operations.records.map((op) => [op.operationId, op.state]))
  const stateOf = ({ operationId }: HotPotatoGameRecord) =>
    operationId === undefined ? undefined : states.get(operationId)
  const expected = classId.toLowerCase()
  return games.records
    .filter((record) => stateOf(record) !== "failed")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((record) => ({
      record,
      current: record.classId.toLowerCase() === expected,
      opening: stateOf(record) === "local" || stateOf(record) === "sent",
    }))
}

export function createHotPotatoGames({ db }: { db: Database }): HotPotatoGames {
  const store = persistentStore<HotPotatoGameRecord>(db, {
    prefix: "acct/hotPotatoGames",
    version: 1,
    id: (record) => record.game,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
