import type { BugReport, RecordSet } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./BugReportsScreen/BugReportsScreen.copy"

/**
 * Whether Settings lists the bug reports: once one is sent, and while the list can't be read, so a
 * failed read never reads as none sent.
 */
export const bugReportsListed = ({ records, failed }: RecordSet<BugReport>): boolean =>
  failed || records.length > 0

/** How many of the reports this device sent the team fixed. */
export const fixedBugReportCount = ({ records }: RecordSet<BugReport>): number =>
  records.filter((report) => report.fixedAt !== undefined).length

/** "today", or the month and day `ms` fell on. */
function day(ms: number, now: number): string {
  const date = new Date(ms)
  return date.toDateString() === new Date(now).toDateString()
    ? copy.today
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

/** The line under a report: when it was fixed, or else when it was sent, as of `now`. */
export function bugReportLine(report: BugReport, now: number): string {
  return report.fixedAt === undefined
    ? fmt(copy.sent, { day: day(report.sentAt, now) })
    : fmt(copy.fixed, { day: day(report.fixedAt, now) })
}
