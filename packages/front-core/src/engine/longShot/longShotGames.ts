import type { CreatedLongShotGame } from "@obsidion/sdk"
import {
  doublerGameRecord,
  doublerGameRows,
  NO_DOUBLER_GAMES,
  type DoublerGameRecord,
  type DoublerGameRow,
  type DoublerGames,
} from "../doubler/doublerGames"
import type { OperationRecord } from "../operations/operationTransition"
import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"

/**
 * A Long shot game this account opened. It keeps a doubler game's facts: the seed is the one thing the chain cannot
 * give back, and the game's secret, address and short link all derive from it.
 */
export type LongShotGameRecord = DoublerGameRecord

/** The Long shot games this account opened, saved before each opening batch is sent. */
export type LongShotGames = DoublerGames

/** A Long shot game on the account's list. */
export type LongShotGameRow = DoublerGameRow

/** The record of a game `createLongShotGame` opened, when its link carries a seed. */
export function longShotGameRecord(
  created: CreatedLongShotGame,
  createdAt: number,
  operationId?: string,
): LongShotGameRecord {
  return doublerGameRecord(created, createdAt, operationId)
}

/** A visitor's Long shot games: none. */
export const NO_LONG_SHOT_GAMES = NO_DOUBLER_GAMES

/**
 * The account's Long shot games, newest first, each against `classId`, the class this build opens games with. A game
 * whose opening failed holds nothing, and is left off.
 */
export function longShotGameRows(
  games: RecordSet<LongShotGameRecord>,
  operations: RecordSet<OperationRecord>,
  classId: string,
): LongShotGameRow[] {
  return doublerGameRows(games, operations, classId)
}

export function createLongShotGames({ db }: { db: Database }): LongShotGames {
  const store = persistentStore<LongShotGameRecord>(db, {
    prefix: "acct/longShotGames",
    version: 1,
    id: (record) => record.game,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
