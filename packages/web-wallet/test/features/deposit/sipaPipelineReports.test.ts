/** The SIPA pipeline's reports: the events its claim runs post. */
import { afterEach, describe, expect, it, vi } from "vitest"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
const { bindAnalyticsConsent } = await import("../../../src/lib/analytics")
const { sipaPipelineReports } = await import("../../../src/features/deposit/sipaPipelineReports")

const events = () =>
  fetchSpy.mock.calls.map(([, init]) => {
    const { event, props } = JSON.parse(String(init?.body))
    const { viewport: _, ...rest } = props
    return [event, rest]
  })

bindAnalyticsConsent(() => true)
afterEach(() => fetchSpy.mockClear())

describe("sipaPipelineReports", () => {
  it("reports a failing sync as the deposit sync's failed action", () => {
    sipaPipelineReports.syncFailed()

    expect(events()).toEqual([
      ["action_failed", { action: "deposit:sync", code: "note_sync_failed" }],
    ])
  })

  it("reports a sweep with its duration, marking a registration's", () => {
    sipaPipelineReports.swept(1_500, false)
    sipaPipelineReports.swept(2_500, true)

    expect(events()).toEqual([
      ["deposit_swept", { duration_ms: 1_500 }],
      ["deposit_swept", { duration_ms: 2_500, registration: true }],
    ])
  })
})
