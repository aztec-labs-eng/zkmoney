/** The deposit screen's hand-out reports: the events it posts, and the modal a failed derivation opens. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")
const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
const { bindAnalyticsConsent } = await import("../../../src/lib/analytics")
const { subscribeErrorModal } = await import("../../../src/errors/errorModal")
const { RegistrationPendingError } = await import(
  "../../../src/features/registration/registrationRail"
)
const { depositHandOutReports } = await import(
  "../../../src/features/deposit/depositHandOutReports"
)

const events = () =>
  fetchSpy.mock.calls.map(([, init]) => {
    const { event, props } = JSON.parse(String(init?.body))
    const { viewport: _, ...rest } = props
    return [event, rest]
  })

let modals: ErrorModalPayload[] = []
beforeAll(() => {
  bindAnalyticsConsent(() => true)
  return subscribeErrorModal((p) => modals.push(p))
})
afterEach(() => {
  modals = []
  fetchSpy.mockClear()
})

describe("depositHandOutReports", () => {
  it("reports a failed derivation and opens the error modal with the friendly words", () => {
    const error = new Error("rpc down")
    const friendly = (e: unknown) => `friendly:${String(e)}`
    depositHandOutReports(friendly).resolveFailed(error, 40)

    expect(events()).toEqual([
      ["address_resolve_failed", { duration_ms: 40, code: expect.any(String) }],
    ])
    expect(modals).toMatchObject([{ message: friendly(error), context: "deposit:resolve" }])
  })

  it("reports a publish waiting for the registration as deferred, and any other as failed", () => {
    const reports = depositHandOutReports(String)
    reports.publishFailed(new RegistrationPendingError({ pending: "message" }), 10)
    reports.publishFailed(new Error("broadcast failed"), 20)

    expect(events()).toEqual([
      ["address_publish_deferred", { reason: "message" }],
      ["address_publish_failed", { duration_ms: 20, code: expect.any(String) }],
    ])
    expect(modals).toEqual([])
  })
})
