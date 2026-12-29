import { describe, expect, it } from "vitest"
import { createBugReports } from "../../../src/engine/bugReports/bugReports"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"

describe("bug reports", () => {
  it("keep a report's first send and first fix, newest first", async () => {
    let at = 0
    const reports = createBugReports({ db: openDatabase(memoryBackend()), now: () => ++at })
    await reports.sent("bug-staging-a", "first")
    await reports.sent("bug-staging-b", "second")
    await reports.sent("bug-staging-a", "again")
    await reports.fixed("bug-staging-a", 50)
    await reports.fixed("bug-staging-a", 90)
    await reports.fixed("bug-staging-c", 90)
    expect(await loadRecords(reports.list)).toEqual([
      { id: "bug-staging-b", text: "second", sentAt: 2 },
      { id: "bug-staging-a", text: "first", sentAt: 1, fixedAt: 50 },
    ])
  })
})
