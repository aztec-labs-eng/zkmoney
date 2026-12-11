import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { beforeEach, expect, it, vi } from "vitest"
import { testDemo } from "../../support/demo"
import { FORWARDED_PROPS } from "../../../../backend/zkmoney-api/src/routes/events"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
const { createAnalytics } = await import("../../../src/lib/analytics")
const { captureLanding } = await import("../../../src/lib/trafficSource")
const { platformStorage } = await import("../../../src/platform/storage/platformStorage")
const f = await import("@obsidion/wallet-features/flows/migration/useMigrationFunnel")

const A = "0xabc"
const analytics = createAnalytics(captureLanding(Date.now()), testDemo())
const P = {
  telemetry: { event: analytics.fireEvent, firstInTab: analytics.firstInTab },
  storage: platformStorage,
  now: () => Date.now(),
}
const halted = { id: "run-1", phase: "needsAttention", halt: "reverted" } as MetadataMigrationRecord
const sent = () =>
  fetchSpy.mock.calls.map(([, init]) => {
    const { event, props } = JSON.parse(String(init?.body))
    delete props.viewport
    return [event, props]
  })

beforeEach(() => {
  f.__newPageLoadForTests()
  localStorage.clear()
  sessionStorage.clear()
  analytics.bindConsent(() => true)
  fetchSpy.mockClear()
})

it("sends nothing without consent", () => {
  analytics.bindConsent(() => false)
  f.reportMigrationPrompted(P, A, "shown", { source: "v6", legs: 1 })
  f.reportMigrationStart(P, A, { legs: 1 })
  expect(fetchSpy).not.toHaveBeenCalled()
})

it("reports the prompt once per tab, and every answer", () => {
  f.reportMigrationPrompted(P, A, "shown", { source: "v6", legs: 1 })
  f.reportMigrationPrompted(P, A, "shown", { source: "v6", legs: 1 })
  f.reportMigrationPrompted(P, A, "withdraw", { source: "v6", legs: 1 })
  expect(sent().map(([, props]) => props.action)).toEqual(["shown", "withdraw"])
})

it("times stages and the end from the first start, across page loads", () => {
  f.reportMigrationStart(P, A, { source: "v6", batches: 3, legs: 1 }, 1_000)
  f.reportMigrationStage(P, A, "broadcasting", 9_000)
  f.reportMigrationStage(P, A, "broadcasting", 9_500)
  f.__newPageLoadForTests()
  f.countMigrationSession(P, A)
  f.reportMigrationCompleted(P, A, 121_000)
  f.reportMigrationCompleted(P, A, 130_000)
  expect(sent()).toEqual([
    ["migration_started", { source: "v6", batches: 3, legs: 1 }],
    ["migration_stage", { stage: "broadcasting", since_start_ms: 8_000 }],
    ["migration_completed", { duration_ms: 120_000, legs: 1, sessions: 2 }],
  ])
})

it("reports a stop once, a restart, a thrown error and a failed check once per tab", () => {
  f.reportMigrationStart(P, A, { legs: 1 }, 1_000)
  f.reportMigrationStop(P, A, "needsAttention", halted, "v6")
  f.reportMigrationStop(P, A, "needsAttention", halted, "v6")
  f.reportMigrationStart(P, A, { legs: 1 }, 10_000)
  f.reportMigrationError(P, A, new WalletError("sponsorship.feesTooHigh"), "v6")
  f.reportMigrationStop(P, A, "failed", null, "v6")
  f.reportMigrationStop(P, A, "failed", null, "v6")
  expect(sent().slice(1)).toEqual([
    ["migration_step_failed", { step: "preparing", source: "v6", kind: "chain", code: "reverted" }],
    ["migration_resumed", { stage: undefined, gap_ms: expect.any(Number) }],
    [
      "migration_step_failed",
      { step: "preparing", source: "v6", kind: "fee", code: "sponsorship.feesTooHigh" },
    ],
    ["migration_step_failed", { step: "check", source: "v6", kind: "check", code: "check_failed" }],
  ])
})

it("joins sources, and sends only values the API forwards", () => {
  expect(f.migrationSource(["v6-sky", "v6", "v6"])).toBe("v6+v6-sky")
  const forwarded = (key: string) => [
    ...(FORWARDED_PROPS[key] as { values: ReadonlySet<string> }).values,
  ]
  expect(forwarded("step")).toEqual(expect.arrayContaining([...f.MIGRATION_STAGES]))
  expect(forwarded("kind")).toEqual(expect.arrayContaining([...f.MIGRATION_FAIL_KINDS]))
  expect(forwarded("action")).toEqual(expect.arrayContaining([...f.MIGRATION_PROMPT_ACTIONS]))
  expect(forwarded("code")).toEqual(
    expect.arrayContaining([...f.MIGRATION_STOP_CODES, ...f.MIGRATION_ERROR_CODES]),
  )
})
