import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { FORWARDED_PROPS } from "../../../../backend/zkmoney-api/src/routes/events"

const fireEvent = vi.fn()
vi.mock("../../../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/analytics")>()),
  fireEvent,
}))

const f = await import("../../../src/features/migration/migrationFunnel")

const A = "0xabc"
const halted: MetadataMigrationRecord = {
  id: "run-1",
  binding: "b",
  phase: "needsAttention",
  allowance: "unknown",
  halt: "reverted",
}
const values = (key: string) => {
  const spec = FORWARDED_PROPS[key]
  return spec?.kind === "enum" ? [...spec.values] : []
}

describe("upgrade funnel", () => {
  beforeEach(() => {
    f.__newPageLoadForTests()
    localStorage.clear()
    sessionStorage.clear()
    fireEvent.mockClear()
  })

  it("reports the prompt once per tab, and every answer", () => {
    f.reportMigrationPrompted(A, "shown", { source: "v6", trigger: "auto", legs: 1 })
    f.reportMigrationPrompted(A, "shown", { source: "v6", trigger: "click", legs: 1 })
    f.reportMigrationPrompted(A, "withdraw", { source: "v6", legs: 1 })
    expect(fireEvent.mock.calls).toEqual([
      ["migration_prompted", { action: "shown", source: "v6", trigger: "auto", legs: 1 }],
      ["migration_prompted", { action: "withdraw", source: "v6", legs: 1 }],
    ])
  })

  it("times stages and the end from the start, across page loads", () => {
    f.reportMigrationStart(A, { source: "v6", batches: 3, legs: 1 }, 1_000)
    f.reportMigrationStage(A, "broadcasting", 9_000)
    f.reportMigrationStage(A, "broadcasting", 9_500)
    f.__newPageLoadForTests()
    f.countMigrationSession(A)
    f.reportMigrationCompleted(A, 121_000)
    f.reportMigrationCompleted(A, 130_000)
    expect(fireEvent.mock.calls).toEqual([
      ["migration_started", { source: "v6", batches: 3, legs: 1 }],
      ["migration_stage", { stage: "broadcasting", since_start_ms: 8_000 }],
      ["migration_completed", { duration_ms: 120_000, legs: 1, sessions: 2 }],
    ])
  })

  it("reports each stop once, a restart as a resume, and every thrown error", () => {
    f.reportMigrationStart(A, { legs: 1 }, 1_000)
    f.reportMigrationStage(A, "preparing", 2_000)
    f.reportMigrationStop(A, "needsAttention", halted, "v6", 3_000)
    f.reportMigrationStop(A, "needsAttention", { ...halted }, "v6", 4_000)
    f.reportMigrationStart(A, { legs: 1 }, 10_000)
    f.reportMigrationError(A, new WalletError("sponsorship.feesTooHigh"), "v6", 11_000)
    expect(fireEvent.mock.calls.slice(2)).toEqual([
      [
        "migration_step_failed",
        { step: "preparing", source: "v6", kind: "chain", code: "reverted" },
      ],
      ["migration_resumed", { stage: "preparing", gap_ms: 7_000 }],
      [
        "migration_step_failed",
        { step: "preparing", source: "v6", kind: "fee", code: "sponsorship.feesTooHigh" },
      ],
    ])
  })

  it("reports a failed check once per tab, without a started upgrade", () => {
    f.reportMigrationStop(A, "failed", null, "v6")
    f.reportMigrationStop(A, "failed", null, "v6")
    sessionStorage.clear()
    f.reportMigrationStop(A, "failed", null, "v6")
    expect(fireEvent.mock.calls).toEqual(
      Array(2).fill([
        "migration_step_failed",
        { step: "check", source: "v6", kind: "check", code: "check_failed" },
      ]),
    )
  })

  it("maps stops and errors to codes and kinds", () => {
    expect(f.migrationStopCode("failed", null)).toBe("check_failed")
    expect(f.migrationStopCode("needsAttention", { ...halted, halt: undefined, stale: true })).toBe(
      "stale_plan",
    )
    expect(f.migrationErrorKind(new WalletError("timeout"))).toBe("network")
    expect(f.migrationErrorKind(new Error("x"))).toBe("error")
    expect(f.migrationSource(["v6-sky", "v6", "v6"])).toBe("v6+v6-sky")
  })

  it("sends only values the API forwards", () => {
    const sent: [string, readonly string[]][] = [
      ["step", f.MIGRATION_STAGES],
      ["stage", f.MIGRATION_STAGES],
      ["code", [...f.MIGRATION_STOP_CODES, ...f.MIGRATION_ERROR_CODES]],
      ["kind", f.MIGRATION_FAIL_KINDS],
      ["action", f.MIGRATION_PROMPT_ACTIONS],
    ]
    for (const [key, list] of sent) expect(values(key)).toEqual(expect.arrayContaining([...list]))
  })
})
