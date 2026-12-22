import { bestEffort } from "@obsidion/core/errors"
import { derived, task, type BugReports, type Task } from "@obsidion/front-core/headless"

export type FixedBugReports = (signal: AbortSignal) => Promise<Readonly<Record<string, number>>>

export const BUG_REPORT_CHECK_MS = 10 * 60_000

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
      const published = await bestEffort("bugReport.fixesUnread", check(signal))
      const fixes = open.get().flatMap((id) => {
        const at = published?.[id]
        return at === undefined ? [] : [{ id, at }]
      })
      for (const { id, at } of fixes) {
        if (signal.aborted) return
        await reports.fixed(id, at)
      }
    },
  })
}
