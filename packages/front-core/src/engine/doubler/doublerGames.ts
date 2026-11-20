import { bytesToBase64Url, type CreatedDoublerGame } from "@obsidion/sdk"
import type { Database, Write } from "../store/database"
import { WalletError } from "../errors"
import type { OperationRecord } from "../operations/operationTransition"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { memoryStore, type ReadonlyStore } from "../store/store"

/**
 * A doubler game this account opened. Its seed is the one thing the chain cannot give back: the game's secret, its
 * address and its short link all derive from it, and the creator needs them to find the game and withdraw its
 * treasury.
 */
export interface DoublerGameRecord {
  /** The game's address; the record key. */
  game: string
  /** The short link's seed, base64url. */
  seed: string
  classId: string
  chainId: number
  rollupVersion: number
  /** The operation that opened the game. */
  operationId?: string
  createdAt: number
}

/** The games this account opened, saved before each opening batch is sent. */
export interface DoublerGames {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<DoublerGameRecord>>
  put(record: DoublerGameRecord, w?: Write): Promise<void>
}

/** The record of a game `createDoublerGame` opened, when its link carries a seed. */
export function doublerGameRecord(
  created: CreatedDoublerGame,
  createdAt: number,
  operationId?: string,
): DoublerGameRecord {
  const { link } = created
  if (!link.seed)
    throw new WalletError("invariant", "a created doubler game's link carries its seed")
  return {
    game: created.game.toString().toLowerCase(),
    seed: bytesToBase64Url(link.seed),
    classId: link.classId.toString(),
    chainId: link.chainId,
    rollupVersion: link.rollupVersion,
    ...(operationId !== undefined && { operationId }),
    createdAt,
  }
}

/** A visitor's games: none. */
export const NO_DOUBLER_GAMES = memoryStore<RecordSet<DoublerGameRecord>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** A game on the account's list. */
export interface DoublerGameRow {
  record: DoublerGameRecord
  /**
   * The game its class runs, one this build opens games with; undefined for an older class's game, which does not open
   * here.
   */
  variant: "classic" | "pot" | undefined
  /** Its opening batch is still proving or waiting on the chain. */
  opening: boolean
}

/**
 * The account's games, newest first, each named by `classIds`, the class this build opens each game with. A game whose
 * opening failed holds nothing, and is left off.
 */
export function doublerGameRows(
  games: RecordSet<DoublerGameRecord>,
  operations: RecordSet<OperationRecord>,
  classIds: Readonly<Record<"classic" | "pot", string>>,
): DoublerGameRow[] {
  const states = new Map(operations.records.map((op) => [op.operationId, op.state]))
  const stateOf = ({ operationId }: DoublerGameRecord) =>
    operationId === undefined ? undefined : states.get(operationId)
  return games.records
    .filter((record) => stateOf(record) !== "failed")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((record) => ({
      record,
      variant: (["classic", "pot"] as const).find(
        (v) => record.classId.toLowerCase() === classIds[v].toLowerCase(),
      ),
      opening: stateOf(record) === "local" || stateOf(record) === "sent",
    }))
}

export function createDoublerGames({ db }: { db: Database }): DoublerGames {
  const store = persistentStore<DoublerGameRecord>(db, {
    prefix: "acct/doublerGames",
    version: 1,
    id: (record) => record.game,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
