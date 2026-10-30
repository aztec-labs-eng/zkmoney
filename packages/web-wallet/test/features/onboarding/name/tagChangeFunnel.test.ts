import { beforeEach, describe, expect, it, vi } from "vitest"
import { ONBOARDING_EVENT_PROPS } from "../../../../../backend/zkmoney-api/src/routes/events"

const fireEvent = vi.fn()
vi.mock("../../../../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/analytics")>()),
  fireOnboardingEvent: fireEvent,
}))
vi.mock("../../../../src/features/registration/webRegistration", () => ({
  getPendingStore: () => ({ current: () => null }),
}))

const {
  TAG_CHANGE_REASONS,
  TAG_CHANGE_ROUTES,
  TAG_CHANGE_STEPS,
  reportTagChangeAbandoned,
  reportTagChangeConfirmed,
  reportTagChangeFunded,
  reportTagChangeOpened,
  reportTagChangeRegistered,
  reportTagChangeRouteChosen,
} = await import("../../../../src/features/onboarding/tagChangeFunnel")

const enumValues = (event: string, key: string) => {
  const spec = ONBOARDING_EVENT_PROPS.get(event)?.[key]
  return spec?.kind === "enum" ? [...spec.values].sort() : []
}

describe("tag-change funnel reporters", () => {
  beforeEach(() => {
    localStorage.clear()
    fireEvent.mockClear()
    vi.useRealTimers()
  })

  it("reports the steps with a balance range, never the balance", () => {
    reportTagChangeOpened()
    reportTagChangeRouteChosen("invite")
    reportTagChangeConfirmed(42_500_000_000_000_000_000n, 18, "faster")
    reportTagChangeAbandoned("confirm", "savings_held")
    expect(fireEvent.mock.calls).toEqual([
      ["tag_change_opened"],
      ["tag_change_route_chosen", { route: "invite" }],
      ["tag_change_confirmed", { amount_bucket: "<50", speed: "faster" }],
      ["tag_change_abandoned", { step: "confirm", reason: "savings_held" }],
    ])
  })

  it("funded and registered emit once per tag, registered timed from funded across a reload", () => {
    vi.useFakeTimers({ now: 1_000_000 })
    reportTagChangeFunded("river", 30_000.4)
    reportTagChangeFunded("river", 60_000)
    vi.setSystemTime(1_090_000)
    reportTagChangeRegistered("river")
    reportTagChangeRegistered("river")
    reportTagChangeRegistered("otter")
    expect(fireEvent.mock.calls).toEqual([
      ["tag_change_funded", { duration_ms: 30_000 }],
      ["tag_change_registered", { duration_ms: 90_000 }],
      ["tag_change_registered"],
    ])
  })

  it("sends only values the onboarding projection keeps", () => {
    expect(enumValues("tag_change_route_chosen", "route")).toEqual([...TAG_CHANGE_ROUTES].sort())
    expect(enumValues("tag_change_abandoned", "step")).toEqual([...TAG_CHANGE_STEPS].sort())
    expect(enumValues("tag_change_abandoned", "reason")).toEqual([...TAG_CHANGE_REASONS].sort())
    expect(enumValues("tag_change_confirmed", "speed")).toEqual(["faster", "standard"])
  })
})
