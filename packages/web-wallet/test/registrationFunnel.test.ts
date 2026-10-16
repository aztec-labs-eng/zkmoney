import { beforeEach, describe, expect, it, vi } from "vitest"
import { walletStorage } from "../src/platform/storage/walletStorage"
import { ONBOARDING_EVENT_PROPS } from "../../backend/zkmoney-api/src/routes/events"

const fireEvent = vi.fn()
vi.mock("../src/lib/analytics", () => ({ fireOnboardingEvent: fireEvent }))
const pending = vi.hoisted(() => ({ record: null as { tag: string; sipaAddress: string } | null }))
vi.mock("../src/features/onboarding/webRegistration", () => ({
  getPendingStore: () => ({ current: () => pending.record }),
}))

const {
  REGISTRATION_ROUTES,
  rememberRegistrationRoute,
  reportRegistrationDepositFunded,
  reportRegistrationDepositShown,
  reportRegistrationDepositSwept,
} = await import("../src/features/onboarding/registrationFunnel")

const ADDR = `0x${"cd".repeat(20)}`

describe("registration funnel reporters", () => {
  beforeEach(() => {
    localStorage.clear()
    fireEvent.mockClear()
  })

  it("each lap emits once per key, across surfaces and durations rounded non-negative", async () => {
    await reportRegistrationDepositShown(ADDR)
    await reportRegistrationDepositShown(ADDR)
    await reportRegistrationDepositFunded(ADDR, 45_000.6)
    await reportRegistrationDepositFunded(ADDR, 90_000)
    await reportRegistrationDepositSwept("acct", -5)
    await reportRegistrationDepositSwept("acct", 10)
    expect(fireEvent.mock.calls).toEqual([
      ["registration_deposit_shown"],
      ["registration_deposit_funded", { duration_ms: 45_001 }],
      ["registration_deposit_swept", { duration_ms: 0 }],
    ])
  })

  it("reports the current registration's route, and none for another tag or address", async () => {
    const current = `0x${"c2".repeat(20)}`
    pending.record = { tag: "river", sipaAddress: current }
    rememberRegistrationRoute("otter", "random")
    await reportRegistrationDepositShown(`0x${"c1".repeat(20)}`)
    rememberRegistrationRoute("river", "past_user")
    await reportRegistrationDepositShown(`0x${"c3".repeat(20)}`)
    await reportRegistrationDepositShown(current.toUpperCase().replace("0X", "0x"))
    expect(fireEvent.mock.calls).toEqual([
      ["registration_deposit_shown"],
      ["registration_deposit_shown"],
      ["registration_deposit_shown", { route: "past_user" }],
    ])
    pending.record = null
  })

  it("reports only routes the onboarding projection keeps", () => {
    const spec = ONBOARDING_EVENT_PROPS.get("registration_deposit_shown")?.route
    expect(spec?.kind === "enum" ? [...spec.values].sort() : []).toEqual(
      [...REGISTRATION_ROUTES].sort(),
    )
  })

  it("the latch persists in localStorage so a reload (fresh module memory) stays deduped", async () => {
    const addr = `0x${"ab".repeat(20)}`
    await reportRegistrationDepositShown(addr)
    const stored = JSON.parse(walletStorage.getItem("webwallet.registration.reported") ?? "{}")
    expect(stored[`shown:${addr}`]).toBe(true)
    // A pre-seeded latch (another tab / an earlier load) suppresses a first in-memory report.
    const other = `0x${"ba".repeat(20)}`
    walletStorage.setItem(
      "webwallet.registration.reported",
      JSON.stringify({ [`shown:${other}`]: true }),
    )
    await reportRegistrationDepositShown(other)
    expect(fireEvent.mock.calls.filter(([e]) => e === "registration_deposit_shown")).toHaveLength(1)
  })

  it("distinct addresses report independently", async () => {
    await reportRegistrationDepositShown(`0x${"e1".repeat(20)}`)
    await reportRegistrationDepositShown(`0x${"e2".repeat(20)}`)
    expect(fireEvent).toHaveBeenCalledTimes(2)
  })
})
