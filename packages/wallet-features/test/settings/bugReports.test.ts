import { describe, expect, it } from "vitest"
import { fmt } from "../../src/fmt"
import { bugReportLine, fixedBugReports } from "../../src/settings/bugReports"
import copy from "../../src/settings/BugReportsScreen/BugReportsScreen.copy"

const NOW = Date.parse("2026-11-26T12:00:00Z")
const EARLIER = Date.parse("2026-11-20T12:00:00Z")

describe("bug reports in Settings", () => {
  it("count the reports the team fixed", () => {
    const records = [
      { id: "bug-staging-a", text: "a", sentAt: EARLIER },
      { id: "bug-staging-b", text: "b", sentAt: EARLIER, fixedAt: NOW },
    ]
    expect(fixedBugReports({ records, loaded: true, failed: false })).toBe(1)
  })

  it("date a report by its fix once fixed, else by its send, and say today for today", () => {
    const sent = { id: "bug-staging-a", text: "a", sentAt: EARLIER }
    const earlierDay = new Date(EARLIER).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    })
    expect(bugReportLine(sent, NOW)).toBe(fmt(copy.sent, { day: earlierDay }))
    expect(bugReportLine({ ...sent, fixedAt: NOW }, NOW)).toBe(fmt(copy.fixed, { day: copy.today }))
  })
})
