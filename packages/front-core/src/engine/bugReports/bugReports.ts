import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"
import { bugReportTransition, type BugReportEvent } from "./bugReportTransition"

export interface BugReport {
  id: string
  text: string
  sentAt: number
  fixedAt?: number
}

export interface BugReports {
  readonly list: ReadonlyStore<RecordSet<BugReport>>
  sent(id: string, text: string): Promise<void>
  fixed(id: string, at: number): Promise<void>
}

export function createBugReports({ db, now }: { db: Database; now: () => number }): BugReports {
  const store = persistentStore<BugReport>(db, {
    prefix: "acct/bugReports",
    version: 1,
    id: (record) => record.id,
    load: "all",
  })
  const apply = async (id: string, event: BugReportEvent) =>
    void (await store.apply(id, (current) => bugReportTransition(current, event)))
  return {
    list: derived([store.view], (set) => ({
      ...set,
      records: [...set.records].sort((a, b) => b.sentAt - a.sentAt),
    })),
    sent: (id, text) => apply(id, { type: "sent", id, text, at: now() }),
    fixed: (id, at) => apply(id, { type: "fixed", at }),
  }
}
