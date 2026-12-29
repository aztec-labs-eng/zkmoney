// @vitest-environment node
// A past user's signup on its link's page: the claim the golden-ticket flow runs for it.
// The link codec's byte checks need one realm, which jsdom splits.
import { afterEach, expect, it, onTestFinished, vi } from "vitest"
import {
  peekTicketSignup,
  saveTicketSignupAccount,
  stashPastUserLink,
  stashTicketSignup,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import type { PastUserVerified } from "@obsidion/wallet-features/registration/pastUser"
import { linkIdentity } from "@obsidion/wallet-features/flows/paylink/linkIdentity"
import { NAME_SCHEDULE } from "@obsidion/wallet-features/flows/paylink/ticketContinuation"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { tabStash } from "../../../src/platform/storage/tabStash"
import { PAYLINK_FRAGMENT } from "../../../../wallet-features/test/fixtures/scanPayloads"
import { closeTestSession, testCore } from "../../support/page"
import { endFlow, openSignup as open } from "../../support/signupFlowHarness"

const tab = new Map<string, string>()
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
})
afterEach(() => {
  endFlow()
  closeTestSession()
  tab.clear()
})

const AMOUNT = 10_600_000_000_000_000_000n
const OXIDE = `0x${"0".repeat(38)}f1`
const verified: PastUserVerified = {
  account: `0x3f${"00".repeat(17)}a91c`,
  proof: "0x01",
  publicInputs: ["0x02", "0x03", "0x04", "0x05"],
  fragment: PAYLINK_FRAGMENT,
}

/**
 * A past user's signup on its link's page, the visitor page's marker stashed, with the earned
 * grant answering `grantPastUser` and the claim answering a custody outcome.
 */
async function pastUserSignup(grantPastUser: () => Promise<string>) {
  await writeDeviceKeys(testCore().database, { storageId: "a1", credentialId: "made" })
  stashPastUserLink(tabStash, PAYLINK_FRAGMENT)
  const { earned_tag } = REGISTRATION_SCHEDULE_DEFAULTS
  stashTicketSignup(tabStash, {
    fragment: PAYLINK_FRAGMENT,
    paid: true,
    pastUser: true,
    feeWaived: true,
    schedule: { fee: earned_tag.fee.toString(), minDeposit: earned_tag.min.toString() },
    amount: AMOUNT.toString(),
  })
  const faster = { tip: 40n, speed: "faster" as const, withdrawalFee: 7n, picks: 1 }
  const opened = await open(undefined, undefined, {
    ticketSignup: true,
    ticketSpeed: { decision: faster, settle: () => faster },
  })
  const { io, front, session } = opened
  session.pastUser.setVerified(verified)
  onTestFinished(() => session.pastUser.setVerified(undefined))
  Object.assign(front, { grantPastUser: vi.fn(grantPastUser) })
  const authProvider = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
  Object.assign(session.auth, { sessionKeys: async () => ({ secretKey: {}, authProvider }) })
  io.makePasskey.mockResolvedValueOnce({ credentialId: "made" })
  const l2Address = `0x${"cd".repeat(32)}`
  // Saving the made account binds it to the link's signup, as the passkey's save does.
  io.saveMadeAccount.mockImplementationOnce(async () => {
    await saveTicketSignupAccount(
      testCore(),
      session.page.config.rpId,
      linkIdentity(PAYLINK_FRAGMENT),
      { credentialId: "made", l2Address, tag: "first" },
    )
    return {
      getAddress: () => ({ toString: () => l2Address }),
      getAuthProvider: () => authProvider,
    }
  })
  io.claimTag.mockResolvedValue({ kind: "custody", oxideAccount: OXIDE })
  return { ...opened, grantPastUser: front.grantPastUser as ReturnType<typeof vi.fn> }
}

/** The claim's tag, earned flag, link marker, separate link deposit and route, from its `n`th call. */
const claimed = (claimTag: ReturnType<typeof vi.fn>, n = 0) => {
  const [, , tag, , , , , earned, , , ticket, deposit, route] = claimTag.mock.calls[n]!
  return { tag, earned, ticket, deposit, route }
}

it("claims on the earned grant, and the link pays at the speed the review chose without a ticket", async () => {
  const { flow, io, grantPastUser } = await pastUserSignup(async () => "granted")

  flow.typeTag("first")
  await flow.unlockAccess("first")
  flow.leaveTerms(false)
  await vi.waitFor(() => expect(io.claimTag).toHaveBeenCalledOnce())

  expect(claimed(io.claimTag)).toMatchObject({
    tag: "first",
    earned: true,
    route: "past_user",
    // The marker carries the tip the review chose, which a separate deposit would override.
    deposit: undefined,
    // A paid marker, so the claim redeems no ticket.
    ticket: {
      paid: true,
      fragment: PAYLINK_FRAGMENT,
      amount: String(AMOUNT),
      proverTip: "40",
      speed: "faster",
      withdrawalFee: "7",
      pastUser: true,
    },
  })
  await vi.waitFor(() => expect(flow.state.get().oxideAccount).toBe(OXIDE))
  expect(grantPastUser).toHaveBeenCalledWith(verified, "first")
})

it("prices a spent grant's signup at the name's own price, and claims it again on the ticket route", async () => {
  const spent = new WalletError("pastUser.alreadyUsed")
  const { flow, io, grantPastUser } = await pastUserSignup(async () => {
    throw spent
  })

  flow.typeTag("first")
  await flow.unlockAccess("first")
  flow.leaveTerms(false)
  await vi.waitFor(() => expect(flow.state.get().route).toBe("paid"))
  expect(io.claimTag).not.toHaveBeenCalled()
  const marker = peekTicketSignup(tabStash)
  expect(marker).toMatchObject({ paid: true, pastUser: true, schedule: NAME_SCHEDULE })
  expect(marker).not.toHaveProperty("feeWaived")

  await flow.unlockAccess("first")
  flow.leaveTerms(false)
  await vi.waitFor(() => expect(io.claimTag).toHaveBeenCalledOnce())
  expect(claimed(io.claimTag)).toMatchObject({ tag: "first", route: "ticket" })
  expect(grantPastUser).toHaveBeenCalledOnce()
})
