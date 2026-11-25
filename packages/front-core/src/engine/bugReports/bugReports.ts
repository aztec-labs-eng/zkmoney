/**
 * The bug reports this wallet sent from this device. Each carries a random id that its email takes to
 * the team; a published list of fixed ids says when the team fixed it, and the words never leave the
 * device again.
 */
import { bestEffort } from "../errors"
import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"
import { task, type Task } from "../runtime/runtime"

export interface BugReport {
  /** The id this wallet minted for it, which names the network it was sent on. */
  id: string
  text: string
  sentAt: number
  /** When the team fixed it, as the published list says. */
  fixedAt?: number
}

export type BugReportEvent =
  | { type: "sent"; id: string; text: string; at: number }
  | { type: "fixed"; at: number }

/** A report is saved once, when the API accepts it, and marked fixed once. */
export function bugReportTransition(
  current: BugReport | undefined,
  event: BugReportEvent,
): BugReport | undefined {
  switch (event.type) {
    case "sent":
      return current ? undefined : { id: event.id, text: event.text, sentAt: event.at }
    case "fixed":
      return current && current.fixedAt === undefined
        ? { ...current, fixedAt: event.at }
        : undefined
  }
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

/** The fixed reports among `ids`, with when; ids the published list does not hold are left out. */
export type FixedBugReports = (
  ids: readonly string[],
  signal: AbortSignal,
) => Promise<readonly { id: string; fixedAt: number }[]>

export const BUG_REPORT_CHECK_MS = 10 * 60_000

/**
 * Asks, while the page shows and some report is still open, which open reports the team fixed, and
 * saves each one's fix.
 */
export function bugReportChecks({
  reports,
  check,
}: {
  reports: Pick<BugReports, "list" | "fixed">
  check: FixedBugReports
}): Task {
  const open = derived([reports.list], ({ records }) =>
    records.filter((r) => r.fixedAt === undefined).map((r) => r.id),
  )
  return task("bugReportChecks", {
    needs: {},
    when: derived([open], (ids) => ids.length > 0),
    every: BUG_REPORT_CHECK_MS,
    run: async ({ signal }) => {
      const fixed = await bestEffort("unknown", check(open.get(), signal))
      for (const { id, fixedAt } of fixed ?? []) await reports.fixed(id, fixedAt)
    },
  })
}
