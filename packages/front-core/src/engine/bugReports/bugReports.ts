/**
 * The bug reports this wallet sent from this device. Each carries a random id that its email takes to
 * the team; a published list of fixed ids says when the team fixed it, and the words never leave the
 * device again.
 */
import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"
import { bugReportTransition, type BugReportEvent } from "./bugReportTransition"

export interface BugReport {
  /** The id this wallet minted for it, which names the network it was sent on. */
  id: string
  text: string
  sentAt: number
  /** When the team fixed it, as the published list says. */
  fixedAt?: number
}

export interface BugReports {
  /** Newest first. */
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
