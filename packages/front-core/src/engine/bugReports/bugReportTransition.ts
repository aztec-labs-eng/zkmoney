import type { BugReport } from "./bugReports"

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
