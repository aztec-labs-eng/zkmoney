/** A private donation's two transactions, its kept plan, and finishing it after a reload. */
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  params: {} as Record<string, unknown>,
  saves: false,
}))

vi.mock("../src/platform/storage/walletStorage", () => ({
  walletStorage: {
    getItem: (k: string) => h.store.get(k) ?? null,
    setItem: (k: string, v: string) => void h.store.set(k, v),
    removeItem: (k: string) => void h.store.delete(k),
  },
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/features/operations/operations", () => ({
  runOperation: (input: { operationId: string }, run: (op: unknown) => Promise<unknown>) =>
    run({ operationId: input.operationId }),
}))
vi.mock("../src/features/paylink/splitLink", () => ({ decodeSplitFragment: () => h.params }))
vi.mock("../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => ({ toString: () => "0xPOT" }),
}))
vi.mock("../src/features/paylink/potSavingsSync", () => ({ potSaves: () => h.saves }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({}))
vi.mock("../src/features/onboarding/rails", () => ({ RAIL_REGISTERED: "registered" }))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: () => {} }))

const { planDonation, pendingDonations, runDonation, abandonDonation } = await import(
  "../src/features/paylink/potDonation"
)

type Plan = Awaited<ReturnType<typeof planDonation>>
const steps = (held = 0n) => ({
  held: vi.fn(async (_plan: Plan) => held),
  fund: vi.fn(async (_plan: Plan, _operationId: string) => "0xfund"),
  release: vi.fn(async (_plan: Plan, _operationId: string) => "0xrelease"),
})

beforeEach(() => {
  h.store.clear()
  h.params = { name: "Community garden", potOpen: true }
  h.saves = false
})

describe("private donations", () => {
  it("keeps the plan from before the signature until the pot is paid, one relay per donation", async () => {
    const plan = await planDonation("frag", 25n)
    const next = await planDonation("frag", 5n)
    expect(next.k).toBe(plan.k + 1)
    expect(pendingDonations("0xpot").map((p) => p.k)).toEqual([plan.k, next.k])
    const s = steps()
    await expect(runDonation(plan, s)).resolves.toEqual({ funded: "0xfund", released: "0xrelease" })
    expect(s.fund).toHaveBeenCalledOnce()
    expect(s.release.mock.calls[0]![0]).toMatchObject({ k: plan.k, funded: "0xfund" })
    expect(pendingDonations().map((p) => p.k)).toEqual([next.k])
  })

  it("after a reload between the two, sends only the second", async () => {
    const plan = await planDonation("frag", 25n)
    const s = steps()
    s.release.mockRejectedValueOnce(new Error("tab closed"))
    await expect(runDonation(plan, s)).rejects.toThrow("tab closed")
    const [kept] = pendingDonations()
    expect(kept).toMatchObject({ k: plan.k, funded: "0xfund" })
    const again = steps()
    await runDonation(kept!, again)
    expect(again.fund).not.toHaveBeenCalled()
    expect(again.release).toHaveBeenCalledOnce()
    expect(pendingDonations()).toEqual([])
  })

  it("never funds a relay twice: a first transaction that landed unrecorded is found by its balance", async () => {
    const plan = await planDonation("frag", 25n)
    const s = steps(25n)
    await runDonation(plan, s)
    expect(s.fund).not.toHaveBeenCalled()
    expect(s.release).toHaveBeenCalledOnce()
  })

  it("only takes donations on a DAI pot open to its link", async () => {
    h.params = { potOpen: false }
    await expect(planDonation("frag", 1n)).rejects.toThrow(/doesn't take donations/)
    h.params = { potOpen: true }
    h.saves = true
    await expect(planDonation("frag", 1n)).rejects.toThrow(/savings/)
    h.saves = false
    await expect(planDonation("frag", 0n)).rejects.toThrow(/amount/)
    expect(pendingDonations()).toEqual([])
  })

  it("drops a plan whose first transaction never went out, never one that did", async () => {
    const plan = await planDonation("frag", 25n)
    abandonDonation({ ...plan, funded: "0xfund" })
    expect(pendingDonations()).toHaveLength(1)
    abandonDonation(plan)
    expect(pendingDonations()).toEqual([])
  })
})
