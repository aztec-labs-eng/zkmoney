// @vitest-environment node
/**
 * Which account a sponsored batch names as its payer: the one the resolver returns when it holds
 * the rail's note, else the acting account on its own note, else the acting account subscribing.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const { loadClaimFpcPolicy, registerSponsorFpc, hasClaimFpcSubscription } = vi.hoisted(() => ({
  loadClaimFpcPolicy: vi.fn(),
  registerSponsorFpc: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  claimFpcPolicySponsorsAnyCall: () => true,
  loadClaimFpcPolicy,
  registerSponsorFpc,
  hasClaimFpcSubscription,
}))
vi.mock("../../../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
const { collectOnboardingKeys, buildClaimSubscribeWitness } = vi.hoisted(() => ({
  collectOnboardingKeys: vi.fn(),
  buildClaimSubscribeWitness: vi.fn(),
}))
vi.mock("../../../src/features/onboarding/oxideOnboarding", () => ({
  collectOnboardingKeys,
  buildClaimSubscribeWitness,
}))
const { nameClaimRecord } = vi.hoisted(() => ({ nameClaimRecord: vi.fn() }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  NameClaimStore: { get: () => ({ get: nameClaimRecord }) },
}))

import {
  claimSponsorContext,
  noteSubscribed,
  setSponsorAccountsResolver,
  type SponsorAccounts,
} from "../../../src/features/onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../../../src/features/onboarding/rails"

const RAIL = { railId: 1, name: RAIL_REGISTERED, gate: "nameClaim", policy: { root: "0xp" } }
const REGISTERED = { name: "ClaimFPC:registered" }

const address = (s: string) => ({ toString: () => s })
const account = (at: string) => ({ getAddress: () => address(at) } as never)
let fpcSerial = 0

/** One instance per case: a subscribed answer is memoized per (account, instance, rail). */
function setup(subscribed: string[], accounts: SponsorAccounts) {
  vi.clearAllMocks()
  const fpc = `0x${(0x1000 + ++fpcSerial).toString(16).padStart(64, "0")}`
  loadClaimFpcPolicy.mockResolvedValue({ rail: RAIL, fpcAddress: address(fpc) })
  registerSponsorFpc.mockResolvedValue(REGISTERED)
  hasClaimFpcSubscription.mockImplementation(async (_w, _f, _a, user: { toString(): string }) =>
    subscribed.includes(user.toString()),
  )
  nameClaimRecord.mockResolvedValue({ handle: "tag", signature: "0xs", nonce: "1", deadline: "2" })
  collectOnboardingKeys.mockResolvedValue({ secretKey: "0xmsk", pubkeyHex: "0xpub" })
  buildClaimSubscribeWitness.mockResolvedValue({ nameHash: new Uint8Array(32) })
  return {
    wallet: { pxe: {}, node: {} },
    account: accounts.acting,
    contractService: { getArtifactForContract: vi.fn().mockResolvedValue({}) },
    payerFor: async () => accounts,
  } as never
}

const askedFor = () => hasClaimFpcSubscription.mock.calls.map(([, , , user]) => user.toString())

describe("the payer of a sponsored batch", () => {
  afterEach(() => setSponsorAccountsResolver(undefined))

  it("is the resolved payer when it holds the note", async () => {
    const payer = account("0xpayer")
    const acting = account("0xacting")
    const sponsor = await claimSponsorContext(
      setup(["0xpayer"], { payer, acting }),
      RAIL_REGISTERED,
    )
    expect(sponsor.payer?.toString()).toBe("0xpayer")
    expect(sponsor.subscribe).toBeUndefined()
    expect(askedFor()).toEqual(["0xpayer"])
  })

  it("is the acting account on its own note when the payer's is gone", async () => {
    const payer = account("0xpayer2")
    const acting = account("0xacting2")
    const sponsor = await claimSponsorContext(
      setup(["0xacting2"], { payer, acting }),
      RAIL_REGISTERED,
    )
    expect(sponsor.payer).toBeUndefined()
    expect(sponsor.subscribe).toBeUndefined()
    expect(askedFor()).toEqual(["0xpayer2", "0xacting2"])
  })

  it("is the acting account subscribing itself when neither holds a note", async () => {
    const payer = account("0xpayer3")
    const acting = account("0xacting3")
    const sponsor = await claimSponsorContext(setup([], { payer, acting }), RAIL_REGISTERED)
    expect(sponsor.payer).toBeUndefined()
    expect(sponsor.subscribe).toBeDefined()
    expect(collectOnboardingKeys).toHaveBeenCalledWith(acting)
    // An answered "unsubscribed" is taken at once, not retried.
    expect(askedFor()).toEqual(["0xpayer3", "0xacting3"])
  })

  it("is unnamed when the acting account pays itself", async () => {
    const acting = account("0xself")
    const sponsor = await claimSponsorContext(
      setup(["0xself"], { payer: acting, acting }),
      RAIL_REGISTERED,
    )
    expect(sponsor.payer).toBeUndefined()
    expect(askedFor()).toEqual(["0xself"])
  })

  it("comes from the installed resolver when the deps name none", async () => {
    const payer = account("0xpayer5")
    const acting = account("0xacting5")
    const deps = setup(["0xpayer5"], { payer, acting })
    delete (deps as { payerFor?: unknown }).payerFor
    setSponsorAccountsResolver(async () => ({ payer, acting }))
    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).payer?.toString()).toBe("0xpayer5")

    setSponsorAccountsResolver(undefined)
    hasClaimFpcSubscription.mockResolvedValue(true)
    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).payer).toBeUndefined()
    expect(askedFor()).toEqual(["0xpayer5", "0xacting5"])
  })
})

/**
 * After a rotation, a subscribe by the one-key account fails its identity check: the L1 record names
 * the two-key account.
 */
describe("a failed subscription read", () => {
  afterEach(() => vi.useRealTimers())

  it("is read again, and the payer's note it then finds pays", async () => {
    vi.useFakeTimers()
    const payer = account("0xpayer6")
    const acting = account("0xacting6")
    const deps = setup(["0xpayer6"], { payer, acting })
    hasClaimFpcSubscription.mockRejectedValueOnce(new Error("node timeout"))
    const pending = claimSponsorContext(deps, RAIL_REGISTERED)
    await vi.runAllTimersAsync()
    const sponsor = await pending
    expect(sponsor.payer?.toString()).toBe("0xpayer6")
    expect(sponsor.subscribe).toBeUndefined()
    expect(askedFor()).toEqual(["0xpayer6", "0xpayer6"])
  })

  it("that keeps failing fails the batch instead of subscribing, and is read again next time", async () => {
    vi.useFakeTimers()
    const payer = account("0xpayer7")
    const acting = account("0xacting7")
    const deps = setup(["0xpayer7"], { payer, acting })
    hasClaimFpcSubscription.mockRejectedValue(new Error("node timeout"))
    const failed = expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toThrow(
      /could not confirm it is sponsored/,
    )
    await vi.runAllTimersAsync()
    await failed
    expect(askedFor()).toEqual(["0xpayer7", "0xpayer7", "0xpayer7"])
    expect(collectOnboardingKeys).not.toHaveBeenCalled()

    hasClaimFpcSubscription.mockResolvedValue(true)
    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).payer?.toString()).toBe("0xpayer7")
  })

  it("keeps a subscribe noted while it was being read", async () => {
    vi.useFakeTimers()
    const payer = account("0xpayer8")
    const acting = account("0xacting8")
    const deps = setup([], { payer, acting })
    hasClaimFpcSubscription.mockRejectedValue(new Error("node timeout"))
    const failed = expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toThrow(
      /could not confirm it is sponsored/,
    )
    await vi.advanceTimersByTimeAsync(0)
    const { fpcAddress } = await loadClaimFpcPolicy.mock.results[0].value
    noteSubscribed(payer, fpcAddress, RAIL.railId)
    await vi.runAllTimersAsync()
    await failed

    hasClaimFpcSubscription.mockClear().mockResolvedValue(false)
    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).payer?.toString()).toBe("0xpayer8")
    expect(askedFor()).toEqual([])
  })
})
