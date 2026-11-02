import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  FORWARDED_PROPS,
  ONBOARDING_EVENT_PROPS,
} from "../../../../backend/zkmoney-api/src/routes/events"

const fireEvent = vi.fn()
const fireOnboardingEvent = vi.fn()
vi.mock("../../../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/analytics")>()),
  fireEvent,
  fireOnboardingEvent,
}))

const ACCOUNT = "0xAbC0000000000000000000000000000000000001"

const f = await import("../../../src/features/migration/migrationFunnel")

const record = (patch: Partial<MetadataMigrationRecord> = {}): MetadataMigrationRecord => ({
  id: "run-1",
  binding: "b",
  phase: "needsAttention",
  allowance: "unknown",
  ...patch,
})

const enumValues = (spec: { kind: string; values?: ReadonlySet<string> } | undefined) =>
  spec?.kind === "enum" ? [...spec.values!] : []

describe("upgrade funnel reporters", () => {
  beforeEach(() => {
    f.__newPageLoadForTests()
    localStorage.clear()
    sessionStorage.clear()
    fireEvent.mockClear()
    fireOnboardingEvent.mockClear()
  })

  it("reports the prompt once per tab, in both streams, with no account", async () => {
    f.reportMigrationPromptShown(ACCOUNT, "auto", 2)
    f.reportMigrationPromptShown(ACCOUNT, "click", 2)
    expect(fireEvent.mock.calls).toEqual([["migration_prompt_shown", { trigger: "auto", legs: 2 }]])
    expect(fireOnboardingEvent.mock.calls).toEqual([["migration_count_shown"]])
  })

  it("times stages and the end from the start, across page loads", async () => {
    f.reportMigrationStart(ACCOUNT, 1, 1_000)
    f.reportMigrationStage(ACCOUNT, "preparing", 1_500)
    f.reportMigrationStage(ACCOUNT, "broadcasting", 9_000)
    f.reportMigrationStage(ACCOUNT, "preparing", 9_500)
    f.__newPageLoadForTests()
    f.countMigrationSession(ACCOUNT)
    f.countMigrationSession(ACCOUNT)
    f.reportMigrationStage(ACCOUNT, "arriving", 60_000)
    f.reportMigrationStage(ACCOUNT, "done", 61_000)
    f.reportMigrationCompleted(ACCOUNT, 121_000)
    f.reportMigrationCompleted(ACCOUNT, 130_000)
    expect(fireEvent.mock.calls).toEqual([
      ["migration_started", { legs: 1 }],
      ["migration_stage", { stage: "preparing", since_start_ms: 500 }],
      ["migration_stage", { stage: "broadcasting", since_start_ms: 8_000 }],
      ["migration_stage", { stage: "arriving", since_start_ms: 59_000 }],
      ["migration_completed", { duration_ms: 120_000, legs: 1, sessions: 2 }],
    ])
    expect(fireOnboardingEvent.mock.calls).toEqual([
      ["migration_count_started"],
      ["migration_count_completed"],
    ])
  })

  it("reports nothing for a run this browser did not start", async () => {
    f.countMigrationSession(ACCOUNT)
    f.reportMigrationStage(ACCOUNT, "arriving")
    f.reportMigrationCompleted(ACCOUNT)
    expect(fireEvent).not.toHaveBeenCalled()
    expect(fireOnboardingEvent).not.toHaveBeenCalled()
  })

  it("reports each stop once with its stage and code, and a restart as a resume", async () => {
    f.reportMigrationStart(ACCOUNT, 0, 1_000)
    f.reportMigrationStage(ACCOUNT, "broadcasting", 2_000)
    const halted = record({ halt: "reverted" })
    f.reportMigrationStop(ACCOUNT, "needsAttention", halted, 3_000)
    f.reportMigrationStop(ACCOUNT, "needsAttention", { ...halted }, 4_000)
    f.reportMigrationStart(ACCOUNT, 0, 10_000)
    f.reportMigrationStop(ACCOUNT, "needsAttention", halted, 11_000)
    expect(fireEvent.mock.calls.slice(2)).toEqual([
      ["migration_needs_attention", { stage: "broadcasting", code: "reverted" }],
      ["migration_resumed", { stage: "broadcasting", gap_ms: 7_000 }],
      ["migration_needs_attention", { stage: "broadcasting", code: "reverted" }],
    ])
    expect(fireOnboardingEvent.mock.calls.slice(1)).toEqual([
      ["migration_count_failed", { stage: "broadcasting", code: "reverted" }],
      ["migration_count_failed", { stage: "broadcasting", code: "reverted" }],
    ])
  })

  it("names a failed check, a declined approval and a closed passkey prompt", async () => {
    const { migrationStopCode } = f
    expect(migrationStopCode("failed", null)).toBe("check_failed")
    expect(migrationStopCode("needsApproval", record())).toBe("approval_needed")
    expect(migrationStopCode("needsAttention", record({ refused: true }))).toBe("passkey_refused")
    expect(migrationStopCode("needsAttention", record({ stale: true }))).toBe("stale_plan")
    expect(migrationStopCode("needsAttention", record({ halt: "account" }))).toBe("wrong_account")
    expect(migrationStopCode("needsAttention", record())).toBe("unknown")
  })

  it("sends only stages and codes the API keeps, in both streams", async () => {
    const { MIGRATION_STAGES, MIGRATION_STOP_CODES } = f
    const count = ONBOARDING_EVENT_PROPS.get("migration_count_failed")
    expect(enumValues(count?.stage).sort()).toEqual([...MIGRATION_STAGES].sort())
    expect(enumValues(count?.code).sort()).toEqual([...MIGRATION_STOP_CODES].sort())
    for (const stage of MIGRATION_STAGES) expect(enumValues(FORWARDED_PROPS.stage)).toContain(stage)
    for (const code of MIGRATION_STOP_CODES)
      expect(enumValues(FORWARDED_PROPS.code)).toContain(code)
  })
})
