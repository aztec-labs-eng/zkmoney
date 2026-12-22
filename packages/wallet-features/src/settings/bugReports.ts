import type { BugReport, RecordSet } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./BugReportsScreen/BugReportsScreen.copy"

export const bugReportsListed = ({ records, failed }: RecordSet<BugReport>): boolean =>
  failed || records.length > 0

export const fixedBugReportCount = ({ records }: RecordSet<BugReport>): number =>
  records.filter((report) => report.fixedAt !== undefined).length

function day(ms: number, now: number): string {
  const date = new Date(ms)
  return date.toDateString() === new Date(now).toDateString()
    ? copy.today
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

export function bugReportLine(report: BugReport, now: number): string {
  return report.fixedAt === undefined
    ? fmt(copy.sent, { day: day(report.sentAt, now) })
    : fmt(copy.fixed, { day: day(report.fixedAt, now) })
}
