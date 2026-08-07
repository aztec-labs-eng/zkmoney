// @vitest-environment jsdom
/**
 * Badge tap behavior. The load-bearing cases are the terminal ones: BOTH failure phases must
 * re-claim under a FRESH name — a lost race gave the name away, and `failed_terminal` means the
 * claim budget for that (device, name) pair is spent, so retrying it can only fail again.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"

vi.mock("@obsidion/front-core", async () => await import("../shims/frontCoreRegistration"))

const mocks = vi.hoisted(() => ({
  resume: vi.fn(async () => "pending" as const),
  register: vi.fn(async (_tag: string) => ({ status: "submitted" as const })),
  recordTag: vi.fn(async () => undefined),
  recordMapping: vi.fn(async () => undefined),
  alert: vi.fn(),
  generatedTags: ["fresh-one", "fresh-two", "fresh-three", "fresh-four", "fresh-five"],
}))

vi.mock("react-native", () => ({ Alert: { alert: mocks.alert } }))

vi.mock("random-words", () => ({
  generate: () => [mocks.generatedTags.shift() ?? "fallback-tag"],
}))

vi.mock("../../src/hooks/useOxideAccountRegistration", () => ({
  useOxideAccountRegistration: () => mocks.register,
  useOxideRegistrationResume: () => mocks.resume,
}))

vi.mock("../../src/profile/currentWalletIdentity", () => ({
  recordCurrentWalletIdentityTag: mocks.recordTag,
}))

vi.mock("../../src/platform/passkey/passkeyIdentityMapping", () => ({
  recordPasskeyIdentityMapping: mocks.recordMapping,
}))

const { useRegistrationBadgeTap } = await import("../../src/hooks/useRegistrationBadgeTap")
const { registrationFallback, REG_ACCOUNT, REG_L2_ADDRESS } = await import(
  "../helpers/pendingRegistration"
)

type AlertButton = { text: string; onPress?: () => void }

function record(phase: "failed_taken" | "failed_terminal") {
  return { account: REG_ACCOUNT, ...registrationFallback({ phase }) }
}

/** Runs the tap and invokes the named button from the alert it raised. */
function tapThen(snapshot: Parameters<typeof useRegistrationBadgeTap>[0], button: string): void {
  const { result } = renderHook(() => useRegistrationBadgeTap(snapshot))
  result.current()
  const buttons = (mocks.alert.mock.calls.at(-1)?.[2] ?? []) as AlertButton[]
  const match = buttons.find((b) => b.text === button)
  expect(match, `alert had no "${button}" button`).toBeDefined()
  match!.onPress?.()
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.generatedTags = ["fresh-one", "fresh-two", "fresh-three", "fresh-four", "fresh-five"]
  mocks.register.mockImplementation(async () => ({ status: "submitted" as const }))
})

describe("useRegistrationBadgeTap", () => {
  it("does nothing while no registration is in flight", () => {
    const { result } = renderHook(() => useRegistrationBadgeTap({ state: "none", record: null }))
    result.current()
    expect(mocks.alert).not.toHaveBeenCalled()
  })

  it("forces a tick past the backoff gate from the pending explainer", () => {
    tapThen({ state: "pending", record: { account: REG_ACCOUNT, ...registrationFallback() } }, "Check now")
    expect(mocks.resume).toHaveBeenCalledWith({ force: true })
  })

  it("forces a tick from the escalated explainer", () => {
    tapThen({ state: "escalated", record: { account: REG_ACCOUNT, ...registrationFallback() } }, "Check now")
    expect(mocks.resume).toHaveBeenCalledWith({ force: true })
  })

  it("re-claims a fresh tag after a lost name race", async () => {
    tapThen({ state: "failed", record: record("failed_taken") }, "Claim new tag")
    await vi.waitFor(() => expect(mocks.recordTag).toHaveBeenCalled())

    expect(mocks.register).toHaveBeenCalledTimes(1)
    expect(mocks.register).toHaveBeenCalledWith("fresh-one")
    expect(mocks.recordTag).toHaveBeenCalledWith({ l2Address: REG_L2_ADDRESS, tag: "fresh-one" })
    expect(mocks.recordMapping).toHaveBeenCalledWith({
      l2Address: REG_L2_ADDRESS,
      usertag: "fresh-one",
    })
  })

  it("steers an exhausted claim budget onto a different name, never the same one", async () => {
    tapThen({ state: "failed", record: record("failed_terminal") }, "Claim new tag")
    await vi.waitFor(() => expect(mocks.register).toHaveBeenCalled())

    expect(mocks.register).not.toHaveBeenCalledWith("alice")
    expect(mocks.register).toHaveBeenCalledWith("fresh-one")
  })

  it("retries with further fresh tags while the server reports taken", async () => {
    mocks.register
      .mockImplementationOnce(async () => ({ status: "taken" }) as never)
      .mockImplementationOnce(async () => ({ status: "registered" }) as never)

    tapThen({ state: "failed", record: record("failed_taken") }, "Claim new tag")
    await vi.waitFor(() => expect(mocks.recordTag).toHaveBeenCalled())

    expect(mocks.register.mock.calls.map((c) => c[0])).toEqual(["fresh-one", "fresh-two"])
    expect(mocks.recordTag).toHaveBeenCalledWith({ l2Address: REG_L2_ADDRESS, tag: "fresh-two" })
  })

  it("surfaces a re-claim failure without writing an identity", async () => {
    mocks.register.mockImplementation(async () => {
      throw new Error("network down")
    })

    tapThen({ state: "failed", record: record("failed_taken") }, "Claim new tag")
    await vi.waitFor(() =>
      expect(mocks.alert).toHaveBeenCalledWith("Couldn't claim your tag", expect.any(String)),
    )
    expect(mocks.recordTag).not.toHaveBeenCalled()
  })
})
