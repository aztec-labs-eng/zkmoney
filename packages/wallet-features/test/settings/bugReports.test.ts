import { describe, expect, it } from "vitest"
import { fmt } from "../../src/fmt"
import { bugReportLine, bugReportsListed, fixedBugReportCount } from "../../src/settings/bugReports"
import copy from "../../src/settings/BugReportsScreen/BugReportsScreen.copy"

const NOW = Date.parse("2026-11-26T12:00:00Z")
const EARLIER = Date.parse("2026-11-20T12:00:00Z")

describe("bug reports in Settings", () => {
  it("count the reports the team fixed", () => {
    const records = [
      { id: "bug-staging-a", text: "a", sentAt: EARLIER },
      { id: "bug-staging-b", text: "b", sentAt: EARLIER, fixedAt: NOW },
    ]
    expect(fixedBugReportCount({ records, loaded: true, failed: false })).toBe(1)
  })

  it("are listed once one is sent, and while the list can't be read", () => {
    const sent = { id: "bug-staging-a", text: "a", sentAt: EARLIER }
    expect(bugReportsListed({ records: [], loaded: true, failed: false })).toBe(false)
    expect(bugReportsListed({ records: [], loaded: false, failed: true })).toBe(true)
    expect(bugReportsListed({ records: [sent], loaded: true, failed: false })).toBe(true)
  })

  it("date a report by its fix once fixed, else by its send, and say today for today", () => {
    const sent = { id: "bug-staging-a", text: "a", sentAt: EARLIER }
    expect(bugReportLine(sent, NOW)).toBe(fmt(copy.sent, { day: "Nov 20" }))
    expect(bugReportLine({ ...sent, fixedAt: NOW }, NOW)).toBe(fmt(copy.fixed, { day: copy.today }))
  })
})
