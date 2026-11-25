import { describe, expect, it, vi } from "vitest"
import {
  BUG_REPORT_CHECK_MS,
  bugReportChecks,
  createBugReports,
  type FixedBugReports,
} from "../../../src/engine/bugReports/bugReports"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import { fakeClock, flush, sessions } from "../taskTable"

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

describe("bugReportChecks", () => {
  fakeClock()

  it("asks about the open reports, saves each fix, and stops once none is open", async () => {
    const reports = createBugReports({ db: openDatabase(memoryBackend()), now: () => Date.now() })
    await reports.sent("bug-staging-a", "a")
    vi.advanceTimersByTime(1)
    await reports.sent("bug-staging-b", "b")
    const asked: string[][] = []
    const fixes = [["bug-staging-a"], ["bug-staging-b"]]
    const check: FixedBugReports = async (ids) => {
      asked.push([...ids])
      return (fixes.shift() ?? []).map((id) => ({ id, fixedAt: 7 }))
    }
    const runtime = sessions(startRuntime)
    runtime.tasks.push(bugReportChecks({ reports, check }))
    runtime.start()
    await flush()
    await vi.advanceTimersByTimeAsync(BUG_REPORT_CHECK_MS)
    await vi.advanceTimersByTimeAsync(3 * BUG_REPORT_CHECK_MS)
    runtime.end()
    expect(asked).toEqual([["bug-staging-b", "bug-staging-a"], ["bug-staging-b"]])
    expect((await loadRecords(reports.list)).map((r) => r.fixedAt)).toEqual([7, 7])
  })
})
