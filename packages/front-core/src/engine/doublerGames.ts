import { bytesToBase64Url, type CreatedDoublerGame } from "@obsidion/sdk"
import type { Database, Write } from "./database"
import { WalletError } from "./errors"
import { persistentStore, type RecordSet } from "./persistentStore"
import type { ReadonlyStore } from "./store"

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

export function createDoublerGames({ db }: { db: Database }): DoublerGames {
  const store = persistentStore<DoublerGameRecord>(db, {
    prefix: "acct/doublerGames",
    version: 1,
    id: (record) => record.game,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
