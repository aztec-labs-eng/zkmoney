import { describe, expect, it, vi } from "vitest"
import {
  createBugReports,
  loadRecords,
  memoryBackend,
  openDatabase,
  startRuntime,
} from "@obsidion/front-core/headless"
import {
  BUG_REPORT_CHECK_MS,
  bugReportChecks,
  type FixedBugReports,
} from "../../../src/flows/settings/bugReportChecks"
import { fakeClock, flush, sessions } from "../../../../front-core/test/engine/taskTable"

describe("bugReportChecks", () => {
  fakeClock()

  const FIXED_AT = Date.parse("2026-11-20T10:00:00.000Z")

  it("reads the list while a report is open, saves each listed fix, and stops once none is open", async () => {
    const reports = createBugReports({ db: openDatabase(memoryBackend()), now: () => Date.now() })
    await reports.sent("bug-staging-a", "a")
    vi.advanceTimersByTime(1)
    await reports.sent("bug-staging-b", "b")
    const published: Readonly<Record<string, number>>[] = [
      { "bug-staging-a": FIXED_AT, "bug-staging-other": FIXED_AT },
      { "bug-staging-a": FIXED_AT, "bug-staging-b": FIXED_AT },
    ]
    let reads = 0
    const check: FixedBugReports = async () => published[reads++] ?? {}
    const runtime = sessions(startRuntime)
    runtime.tasks.push(bugReportChecks({ reports, check }))
    runtime.start()
    await flush()
    expect((await loadRecords(reports.list)).map((r) => r.fixedAt)).toEqual([undefined, FIXED_AT])
    await vi.advanceTimersByTimeAsync(BUG_REPORT_CHECK_MS)
    await vi.advanceTimersByTimeAsync(3 * BUG_REPORT_CHECK_MS)
    runtime.end()
    expect(reads).toBe(2)
    expect((await loadRecords(reports.list)).map((r) => r.fixedAt)).toEqual([FIXED_AT, FIXED_AT])
  })

  it("saves no further fix once its run is aborted", async () => {
    const reports = createBugReports({ db: openDatabase(memoryBackend()), now: () => Date.now() })
    await reports.sent("bug-staging-a", "a")
    await reports.sent("bug-staging-b", "b")
    const runtime = sessions(startRuntime)
    const check: FixedBugReports = async () => {
      runtime.end()
      return { "bug-staging-a": FIXED_AT, "bug-staging-b": FIXED_AT }
    }
    runtime.tasks.push(bugReportChecks({ reports, check }))
    runtime.start()
    await flush()
    expect((await loadRecords(reports.list)).map((r) => r.fixedAt)).toEqual([undefined, undefined])
  })
})
