// @vitest-environment node
/**
 * Which account a sponsored batch names as its payer: the one the resolver returns when it holds
 * the rail's note, else the acting account on its own note, else the acting account subscribing.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const { claimSponsorRail, hasClaimFpcSubscription } = vi.hoisted(() => ({
  claimSponsorRail: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  claimFpcPolicySponsorsAnyCall: () => true,
  claimSponsorRail,
  hasClaimFpcSubscription,
}))
const { collectOnboardingKeys } = vi.hoisted(() => ({ collectOnboardingKeys: vi.fn() }))
vi.mock("../../../src/session/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/session/account")>()),
  collectOnboardingKeys,
}))
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { SponsorAccounts } from "@obsidion/front-core"
import {
  claimSponsorContext,
  noteSubscribed,
} from "../../../src/features/registration/claimSponsorship"
import { RAIL_REGISTERED } from "@obsidion/front-core"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"
import { seedDeviceKeys } from "../../support/page"

const RAIL = { railId: 1, name: RAIL_REGISTERED, gate: "nameClaim", policy: { root: "0xp" } }
const TUPLE = { version: "v7", ensDomain: "zk.test" } as unknown as OxideEnvTuple
const REGISTERED = { name: "ClaimFPC:registered" }

const address = (s: string) => ({ toString: () => s })
const account = (at: string) => ({ getAddress: () => address(at) } as never)
let fpcSerial = 0

/** One instance per case: a subscribed answer is memoized per (account, instance, rail). */
async function setup(subscribed: string[], accounts: SponsorAccounts) {
  vi.clearAllMocks()
  const fpc = `0x${(0x1000 + ++fpcSerial).toString(16).padStart(64, "0")}`
  claimSponsorRail.mockResolvedValue({
    sponsor: {
      fpcAddress: address(fpc),
      fpcArtifact: REGISTERED,
      railId: RAIL.railId,
      gate: RAIL.gate,
      policy: RAIL.policy,
    },
    rail: RAIL,
  })
  hasClaimFpcSubscription.mockImplementation(async (_w, _f, _a, user: { toString(): string }) =>
    subscribed.includes(user.toString()),
  )
  await seedDeviceKeys({ storageId: "a1" })
  const session = openTestSession({ primed: { tuple: TUPLE } })
  const { nameClaims } = session
  for (const { getAddress } of [accounts.payer, accounts.acting] as never as {
    getAddress: () => { toString(): string }
  }[])
    await nameClaims.put({
      address: getAddress().toString(),
      handle: "tag",
      signature: "0xs",
      nonce: "1",
      deadline: "2",
    })
  collectOnboardingKeys.mockResolvedValue({ secretKey: new Fr(0xb00751n), pubkeyHex: "0xpub" })
  const sponsors = { ...session.page.sponsors, accounts: async () => accounts }
  return {
    session: Object.assign(Object.create(session), { page: { ...session.page, sponsors } }),
    wallet: { pxe: {}, node: {} },
    account: accounts.acting,
    contractService: { getArtifactForContract: vi.fn().mockResolvedValue({}) },
  } as never
}

const askedFor = () => hasClaimFpcSubscription.mock.calls.map(([, , , user]) => user.toString())

describe("the payer of a sponsored batch", () => {
  afterEach(() => closeSession())

  it("is the acting account on its own note when the payer's is gone", async () => {
    const payer = account("0xpayer2")
    const acting = account("0xacting2")
    const sponsor = await claimSponsorContext(
      await setup(["0xacting2"], { payer, acting }),
      RAIL_REGISTERED,
    )
    expect(sponsor.payer).toBeUndefined()
    expect(sponsor.subscribe).toBeUndefined()
    expect(askedFor()).toEqual(["0xpayer2", "0xacting2"])
  })

  it("is the acting account subscribing itself when neither holds a note", async () => {
    const payer = account(`0x${"b3".repeat(32)}`)
    const acting = account(`0x${"a3".repeat(32)}`)
    const deps = await setup([], { payer, acting })
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    expect(sponsor.payer).toBeUndefined()
    expect(sponsor.subscribe).toBeDefined()
    expect(collectOnboardingKeys).toHaveBeenCalledWith(
      (deps as { session: unknown }).session,
      acting,
    )
  })

  it("reads the NameClaim of the session it is handed after another one becomes current", async () => {
    const acting = account(`0x${"a4".repeat(32)}`)
    const deps = await setup([], { payer: acting, acting })
    closeSession()
    await seedDeviceKeys({ storageId: null })
    openTestSession()

    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).subscribe).toBeDefined()
  })
})

/**
 * After a rotation, a subscribe by the one-key account fails its identity check: the L1 record names
 * the two-key account.
 */
describe("a failed subscription read", () => {
  afterEach(() => closeSession())

  it("fails the batch instead of subscribing, and is read again next time", async () => {
    const payer = account("0xpayer7")
    const acting = account("0xacting7")
    const deps = await setup(["0xpayer7"], { payer, acting })
    hasClaimFpcSubscription.mockRejectedValueOnce(new Error("node timeout"))
    await expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "sponsorship.unconfirmed",
    })
    expect(collectOnboardingKeys).not.toHaveBeenCalled()
    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).payer?.toString()).toBe("0xpayer7")
  })

  it("keeps a subscribe noted while it was being read", async () => {
    const payer = account("0xpayer8")
    const acting = account("0xacting8")
    const deps = await setup([], { payer, acting })
    const { session } = deps as { session: never }
    hasClaimFpcSubscription.mockImplementationOnce(async (_wallet, fpcAddress) => {
      await Promise.resolve() // the read is in flight
      noteSubscribed({ session, account: payer }, fpcAddress, RAIL.railId)
      throw new Error("node timeout")
    })
    await expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "sponsorship.unconfirmed",
    })

    hasClaimFpcSubscription.mockClear()
    expect((await claimSponsorContext(deps, RAIL_REGISTERED)).payer?.toString()).toBe("0xpayer8")
    expect(askedFor()).toEqual([])
  })
})
