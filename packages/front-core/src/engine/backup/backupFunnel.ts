import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"

export interface BackupFunnelMark {
  attemptId: string
  reported: string[]
  timed?: { step: string; at: number }
}

export type BackupFunnelMarks = Readonly<Record<string, BackupFunnelMark>>

export interface BackupFunnel {
  report<T>(
    ids: readonly string[],
    decide: (marks: BackupFunnelMarks) => { next: BackupFunnelMarks; events: T[] },
  ): Promise<T[]>
}

export function createBackupFunnel({ db }: { db: Database }): BackupFunnel {
  const store = persistentStore<BackupFunnelMark>(db, {
    prefix: "acct/backupFunnel",
    version: 1,
    id: (mark) => mark.attemptId,
    load: "all",
  })
  return {
    async report(ids, decide) {
      await store.ready
      return db.write(async (w) => {
        const marks: Record<string, BackupFunnelMark> = {}
        for (const id of ids) {
          const mark = await store.get(id, w)
          if (mark) marks[id] = mark
        }
        const { next, events } = decide(marks)
        for (const id of ids) {
          const mark = next[id]
          if (mark && mark !== marks[id]) await store.put(mark, w)
        }
        return events
      })
    },
  }
}
