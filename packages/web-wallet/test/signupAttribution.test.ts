import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")

const sent: { event: string; props?: Record<string, unknown> }[] = []
let analytics: typeof import("../src/lib/analytics")
let traffic: typeof import("../src/lib/trafficSource")

beforeAll(async () => {
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    return new Response(null, { status: 204 })
  })
  analytics = await import("../src/lib/analytics")
  traffic = await import("../src/lib/trafficSource")
})

beforeEach(() => {
  sent.length = 0
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/link?utm_source=x-post#frag")
  traffic.captureLandingSource()
})

describe("the signup stream's attribution", () => {
  it("rides every acquisition step, never anything else", () => {
    analytics.fireOnboardingEvent("onboarding_account_created", { mode: "create" })
    analytics.fireOnboardingEvent("tag_change_opened")
    expect(sent.map((s) => [s.event, s.props])).toEqual([
      ["onboarding_account_created", { mode: "create", channel: "paylink", source: "x-post" }],
      ["tag_change_opened", undefined],
    ])
  })

  it("reports one landing per tab, from whichever page comes first", () => {
    analytics.reportLanding("paylink")
    analytics.reportLanding("signup")
    expect(sent.map((s) => [s.event, s.props?.page])).toEqual([["landing_viewed", "paylink"]])
  })

  it("every attributed event has a projection that keeps channel and source", async () => {
    const { ONBOARDING_EVENT_PROPS } = await import("../../backend/zkmoney-api/src/routes/events")
    for (const event of analytics.ATTRIBUTED_EVENTS) {
      expect(Object.keys(ONBOARDING_EVENT_PROPS.get(event) ?? {})).toEqual(
        expect.arrayContaining(["channel", "source"]),
      )
    }
  })
})
