import { keyedService } from "../runtime/service"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"

export type FpcRefuelCursor = { portal: string; block: bigint }

export type FpcRefuelCursors = {
  get(fpc: string): Promise<FpcRefuelCursor | undefined>
  save(fpc: string, cursor: FpcRefuelCursor): Promise<void>
}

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

function fpcRefuelCursorTransition(
  current: FpcRefuelCursorRecord | undefined,
  next: FpcRefuelCursorRecord,
): FpcRefuelCursorRecord | undefined {
  const behind = current?.portal === next.portal && next.block <= current.block
  return behind ? undefined : next
}

type FpcRefuelCursorRecord = { fpc: string; portal: string; block: bigint }
