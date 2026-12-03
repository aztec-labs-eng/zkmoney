import { keyedService } from "../runtime/service"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"

/** Where an FPC's next refuel scan starts: a block of one fee juice portal's L1 logs. */
export type FpcRefuelCursor = { portal: string; block: bigint }

/** Where each FPC's next refuel scan starts, so a reload doesn't scan from the floor again. */
export type FpcRefuelCursors = {
  get(fpc: string): Promise<FpcRefuelCursor | undefined>
  /** Leaves the saved cursor when it is the same portal's and further on. */
  save(fpc: string, cursor: FpcRefuelCursor): Promise<void>
}

/**
 * The page's refuel cursors in `db`, its chain reads: they hold chain data, so every account
 * shares them. The store opens on first use, since the page builds this before its database opens.
 */
export function createFpcRefuelCursors({ db }: { db: Database }): FpcRefuelCursors {
  const opened = keyedService("fpcRefuelCursors", { retry: "manual" }, async () => {
    const store = persistentStore<FpcRefuelCursorRecord>(db, {
      prefix: "scans/fpcRefuelCursors",
      version: 1,
      id: (record) => record.fpc,
      load: "all",
    })
    await store.ready
    return store
  })
  return {
    async get(fpc) {
      const record = await (await opened().ready()).get(fpc)
      return record && { portal: record.portal, block: record.block }
    },
    async save(fpc, cursor) {
      const store = await opened().ready()
      await store.apply(fpc, (current) => fpcRefuelCursorTransition(current, { fpc, ...cursor }))
    },
  }
}

/** A cursor only moves on, so a write behind the saved one comes from an older scan. */
function fpcRefuelCursorTransition(
  current: FpcRefuelCursorRecord | undefined,
  next: FpcRefuelCursorRecord,
): FpcRefuelCursorRecord | undefined {
  const behind = current?.portal === next.portal && next.block <= current.block
  return behind ? undefined : next
}

/** One FPC's saved cursor. */
type FpcRefuelCursorRecord = { fpc: string; portal: string; block: bigint }
