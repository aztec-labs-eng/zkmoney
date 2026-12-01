import type { RefuelCursor } from "@obsidion/sdk"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"

/** Where each FPC's next refuel scan starts, so a reload doesn't scan from the floor again. */
export type FpcRefuelCursors = {
  get(fpc: string): Promise<RefuelCursor | undefined>
  /** Leaves the saved cursor when it is the same portal's and further on. */
  save(fpc: string, cursor: RefuelCursor): Promise<void>
}

/** The page's refuel cursors in `db`; they hold chain data, so every account shares them. */
export function createFpcRefuelCursors({ db }: { db: Database }): FpcRefuelCursors {
  const store = persistentStore<FpcRefuelCursor>(db, {
    prefix: "scans/fpcRefuelCursors",
    version: 1,
    id: (record) => record.fpc,
    load: "all",
  })
  return {
    async get(fpc) {
      await store.ready
      const record = await store.get(fpc)
      return record && { portal: record.portal, block: record.block }
    },
    async save(fpc, cursor) {
      await store.ready
      await store.apply(fpc, (current) => fpcRefuelCursorTransition(current, { fpc, ...cursor }))
    },
  }
}

/** A cursor only moves on, so a write behind the saved one comes from an older scan. */
function fpcRefuelCursorTransition(
  current: FpcRefuelCursor | undefined,
  next: FpcRefuelCursor,
): FpcRefuelCursor | undefined {
  const behind = current?.portal === next.portal && next.block <= current.block
  return behind ? undefined : next
}

type FpcRefuelCursor = RefuelCursor & { fpc: string }
