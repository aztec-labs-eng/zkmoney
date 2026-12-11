// The signup flow for a past user: the route its tag takes, and the paylink its check handed out.
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { clearClaimStash, peekClaimStash, stashClaimLink } from "@obsidion/front-core"
import type { PastUserVerified } from "@obsidion/wallet-features/registration/pastUser"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { tabStash } from "../../../src/platform/storage/tabStash"
import { testCore } from "../../support/page"
import { flush, openSignup as open, signupFlowHooks } from "../../support/signupFlowHarness"

signupFlowHooks()

const verified: PastUserVerified = {
  account: `0x3f${"00".repeat(17)}a91c`,
  proof: "0x01",
  publicInputs: ["0x02", "0x03", "0x04", "0x05"],
}

const UNCLAIMED = {
  status: "unclaimed",
  amount: "10.6",
  baseUnits: 10_600_000_000_000_000_000n,
  tokenAddress: "0xtoken",
}

/**
 * A past user's signup whose check handed out `fragment`, with `uses` as the link's voucher count.
 * It claims `first`, or keeps the drawn tag with `keep`. Returns the claim's link deposit, the link
 * the tab held when the claim ran, and the grant spy.
 */
async function claimAsPastUser(fragment: string | undefined, uses = 1, keep = false) {
  await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
  const { flow, io, front, session } = await open(undefined, "drawn", {}, true)
  onTestFinished(() => {
    session.pastUser.setVerified(undefined)
    clearClaimStash(tabStash, peekClaimStash(tabStash) ?? "")
  })
  const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  const saved = {
    getAddress: () => ({ toString: () => `0x${"cd".repeat(32)}` }),
    getAuthProvider: () => authProvider,
  }
  Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
  Object.assign(session, {
    linkVouchers: () => ({ read: async () => uses }),
    linkStatus: () => ({ read: async () => ({ link: UNCLAIMED, missed: false }) }),
  })
  const grantPastUser = vi.fn(async () => "granted")
  Object.assign(front, { grantPastUser })
  session.pastUser.setVerified({ ...verified, ...(fragment ? { fragment } : {}) })
  if (keep) flow.keepDrawnTag()
  else await flow.pickOwnTag("first")
  io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
  io.saveMadeAccount.mockResolvedValueOnce(saved)
  let heldAtClaim: string | null | undefined
  io.claimTag.mockImplementationOnce(async () => {
    heldAtClaim = peekClaimStash(tabStash)
    return { kind: "custody", oxideAccount: `0x${"0".repeat(38)}f1` }
  })
  flow.createChosenAccount()
  await flush()
  flow.activateAccount()
  await vi.waitFor(() => expect(io.claimTag).toHaveBeenCalledOnce())
  return { session, deposit: io.claimTag.mock.calls[0]![11], heldAtClaim, grantPastUser }
}

describe("a past user's own tag", () => {
  it("is free until a grant spends the proof, and after that only on its tag", async () => {
    const { flow, session } = await open()
    onTestFinished(() => session.pastUser.setVerified(undefined))
    // A grant held for a drawn tag spent nothing.
    session.pastUser.setVerified({ ...verified, tag: "drawn" })
    await flow.pickOwnTag("second")
    expect(flow.state.get().route).toBe("past_user")

    session.pastUser.setVerified({ ...verified, tag: "first", spent: true })
    await flow.pickOwnTag("third")
    expect(flow.state.get().route).toBe("paid")
    await flow.pickOwnTag("first")
    expect(flow.state.get().route).toBe("past_user")
  })

  it("is spent on its tag once the claim's grant takes the proof", async () => {
    const { session, deposit } = await claimAsPastUser(undefined)
    expect(session.pastUser.state.get().verified).toMatchObject({ tag: "first", spent: true })
    expect(deposit).toBeUndefined()
  })
})

describe("a past user's pick before any tag", () => {
  it("goes Home with the free pick, which a fresh flow there resumes", async () => {
    const { flow, navigate, session } = await open()
    onTestFinished(() => session.pastUser.setVerified(undefined))
    session.pastUser.setVerified(verified)
    await flow.pickOwnTag("first")
    expect(navigate).toHaveBeenCalledWith("/")
    const home = await open(undefined, "first")
    expect(home.flow.state.get()).toMatchObject({ route: "past_user", chosenTag: "first" })
  })
})

describe("a past user's paylink", () => {
  it.each([
    ["its own tag, spending the grant", false, 1],
    ["a kept drawn tag, spending no grant", true, 0],
  ])(
    "pays the deposit of %s, and enters the tab once the claim named it",
    async (_, keep, grants) => {
      const { deposit, heldAtClaim, grantPastUser } = await claimAsPastUser("pl", 1, keep)
      expect(deposit).toEqual({
        fragment: "pl",
        amount: 10_600_000_000_000_000_000n,
        proverTip: 0n,
        pastUser: true,
      })
      expect(heldAtClaim).toBeNull()
      expect(grantPastUser).toHaveBeenCalledTimes(grants)
      await vi.waitFor(() => expect(peekClaimStash(tabStash)).toBe("pl"))
    },
  )

  it.each([
    ["without a voucher, and leaves the link for Home to claim", 0, undefined, "pl"],
    ["while another link waits in the tab, which stays", 1, "opened", "opened"],
  ] as const)("funds nothing %s", async (_, uses, waiting, held) => {
    if (waiting) stashClaimLink(tabStash, waiting)
    const { deposit } = await claimAsPastUser("pl", uses)
    expect(deposit).toBeUndefined()
    await vi.waitFor(() => expect(peekClaimStash(tabStash)).toBe(held))
  })
})
