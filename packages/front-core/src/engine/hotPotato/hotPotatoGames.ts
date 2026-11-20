import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"
import type { DoublerGameRecord, DoublerGames } from "../doubler/doublerGames"

/**
 * A hot potato game this account opened. It keeps what a doubler game's record keeps, the seed above all: the game's
 * secret, address and short link derive from it, and its opener needs them to find the game and cancel it. Build one
 * with `doublerGameRecord` and list them with `doublerGameRows`; only the store is the game's own, so the two games'
 * lists never mix.
 */
export type HotPotatoGameRecord = DoublerGameRecord

/** The hot potato games this account opened, saved before each opening batch is sent. */
export type HotPotatoGames = DoublerGames

export function createHotPotatoGames({ db }: { db: Database }): HotPotatoGames {
  const store = persistentStore<HotPotatoGameRecord>(db, {
    prefix: "acct/hotPotatoGames",
    version: 1,
    id: (record) => record.game,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
