import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TagChangeAccount } from "../src/features/onboarding/tagChange"

const fireEvent = vi.fn()
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  fireOnboardingEvent: fireEvent,
}))
vi.mock("../src/features/onboarding/webRegistration", () => ({
  getPendingStore: () => ({ current: () => null }),
}))

const { noScheduleCopy, runTagChange, unminedCopy } = await import(
  "../src/features/onboarding/runTagChange"
)

const SCHEDULE = { min: 10n, fee: 5n }
const account = (schedule: TagChangeAccount["schedule"]) =>
  ({ l2Address: "0xnew", sipaAddress: "0xsipa", schedule } as TagChangeAccount)

/** Steps that record their order; each test swaps the one it is about. */
function steps(overrides: Partial<Parameters<typeof runTagChange>[2]> = {}) {
  const calls: string[] = []
  return {
    calls,
    steps: {
      refusal: async () => (calls.push("refusal"), undefined),
      mint: async () => (calls.push("mint"), account(SCHEDULE)),
      fund: async (_: TagChangeAccount, schedule: typeof SCHEDULE) => (
        calls.push(`fund:${schedule.fee}`), { mined: true }
      ),
      switchTo: async (a: TagChangeAccount) => void calls.push(`switch:${a.l2Address}`),
      ...overrides,
    },
  }
}

const abandoned = () =>
  fireEvent.mock.calls.filter(([event]) => event === "tag_change_abandoned").map(([, p]) => p)

let n = 0
const freshTag = () => `river${n++}`

describe("runTagChange", () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    fireEvent.mockClear()
  })

  it("guards, mints, funds against the claim's schedule, then switches", async () => {
    const { calls, steps: s } = steps()
    await expect(runTagChange(freshTag(), Date.now(), s)).resolves.toBeUndefined()
    expect(calls).toEqual(["refusal", "mint", "fund:5", "switch:0xnew"])
    expect(fireEvent.mock.calls.map(([event]) => event)).toEqual(["tag_change_funded"])
  })

  it("a guard refusal returns its copy before any prompt", async () => {
    const { calls, steps: s } = steps({
      refusal: async () => "Move your savings back first.",
    })
    await expect(runTagChange(freshTag(), Date.now(), s)).resolves.toBe(
      "Move your savings back first.",
    )
    expect(calls).toEqual([])
    expect(abandoned()).toEqual([{ step: "confirm", reason: "savings_held" }])
  })

  it("a cancelled passkey stops before the claim's funding", async () => {
    const cancelled = Object.assign(new Error("closed"), { name: "NotAllowedError" })
    const { calls, steps: s } = steps({
      mint: async () => {
        throw cancelled
      },
    })
    await expect(runTagChange(freshTag(), Date.now(), s)).rejects.toBe(cancelled)
    expect(calls).toEqual(["refusal"])
    expect(abandoned()).toEqual([{ step: "account", reason: "passkey_refused" }])
  })

  it("refuses to fund a claim that carried no schedule", async () => {
    const tag = freshTag()
    const { calls, steps: s } = steps({
      mint: async () => (calls.push("mint"), account(undefined)),
    })
    await expect(runTagChange(tag, Date.now(), s)).rejects.toThrow(noScheduleCopy(tag))
    expect(calls).toEqual(["refusal", "mint"])
    expect(abandoned()).toEqual([{ step: "funding", reason: "failed" }])
  })

  it("does not switch while the batch may still land", async () => {
    const tag = freshTag()
    const { calls, steps: s } = steps({
      fund: async () => (calls.push("fund"), { mined: false }),
    })
    await expect(runTagChange(tag, Date.now(), s)).rejects.toThrow(unminedCopy(tag))
    expect(calls).toEqual(["refusal", "mint", "fund"])
  })

  it("a funding refusal is reported by its reason and does not switch", async () => {
    const tag = freshTag()
    const { calls, steps: s } = steps({
      fund: async () => {
        calls.push("fund")
        throw new Error(`Your balance doesn't cover @${tag}.`)
      },
    })
    await expect(runTagChange(tag, Date.now(), s)).rejects.toThrow("doesn't cover")
    expect(calls).toEqual(["refusal", "mint", "fund"])
    expect(abandoned()).toEqual([{ step: "funding", reason: "balance_short" }])
  })
})
