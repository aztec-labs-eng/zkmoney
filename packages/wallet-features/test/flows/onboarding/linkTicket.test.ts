// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
import { beforeEach, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import {
  peekLinkSipa,
  stashLinkSipa,
  type AccountServiceClient,
  type LinkTicketRedeemRequest,
} from "@obsidion/front-core/headless"
import { encodeLinkSipaLink } from "@obsidion/sdk"
import { privateKeyToAddress } from "viem/accounts"
import { redeemStashedLinkTicket } from "../../../src/flows/onboarding/linkTicket"

const KEY = `0x${"11".repeat(32)}` as const
const FUNDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const FRAGMENT = encodeLinkSipaLink({ key: KEY, funder: FUNDER, expiry: 1_900_000_000n })
const keys = { secretKey: new Fr(7n) }

const linkTicket = {
  factory: "0x34b40ba116d5dec75548a9e9a8f15411461e8c70",
  token: "0xf5059a5d33d5853360d16c683c16e67980206f36",
  threshold: "3000000000000000000",
  funders: [FUNDER],
  schedule: { fee: "500000000000000000", minDeposit: "0" },
}

/** The claim server's two calls: its domain info, and a redeem that answers as `redeem` does. */
function accountService(opts: {
  linkTicket?: typeof linkTicket
  redeem?: (req: LinkTicketRedeemRequest) => Promise<void>
}) {
  const redeemed: LinkTicketRedeemRequest[] = []
  const service = {
    domainInfo: async () => ({ linkTicket: opts.linkTicket }),
    redeemLinkTicket: async (req: LinkTicketRedeemRequest) => {
      await opts.redeem?.(req)
      redeemed.push(req)
      return {}
    },
  } as unknown as Pick<AccountServiceClient, "domainInfo" | "redeemLinkTicket">
  return { service, redeemed }
}

const refusal = (status: number, error: string) =>
  new WalletError("accountService.refused", error, { data: { status: String(status), error } })

describe("redeemStashedLinkTicket", () => {
  const tab = new Map<string, string>()
  const stash = {
    get: (key: string) => tab.get(key) ?? null,
    set: (key: string, value: string) => void tab.set(key, value),
    remove: (key: string) => void tab.delete(key),
  }
  beforeEach(() => tab.clear())

  it("spends nothing with no link on the tab", async () => {
    const { service, redeemed } = accountService({ linkTicket })
    await expect(redeemStashedLinkTicket(stash, service, keys)).resolves.toBe("none")
    expect(redeemed).toEqual([])
  })

  it("leaves the claim to the name's price on a network with no link tickets", async () => {
    stashLinkSipa(stash, FRAGMENT)
    const { service, redeemed } = accountService({})
    await expect(redeemStashedLinkTicket(stash, service, keys)).resolves.toBe("unavailable")
    expect(redeemed).toEqual([])
  })

  it("redeems the stashed link's ticket, naming the link by what its address commits to", async () => {
    stashLinkSipa(stash, FRAGMENT)
    const { service, redeemed } = accountService({ linkTicket })
    await expect(redeemStashedLinkTicket(stash, service, keys)).resolves.toBe("redeemed")
    expect(redeemed).toHaveLength(1)
    expect(redeemed[0]).toMatchObject({
      linkKey: privateKeyToAddress(KEY),
      funder: FUNDER,
      expiry: "1900000000",
    })
    // The link still pays the registration address after its ticket is spent.
    expect(peekLinkSipa(stash)?.fragment).toBe(FRAGMENT)
  })

  it("keeps the link while tickets are paused", async () => {
    stashLinkSipa(stash, FRAGMENT)
    const { service } = accountService({
      linkTicket,
      redeem: () => Promise.reject(refusal(503, "ticket_paused")),
    })
    await expect(redeemStashedLinkTicket(stash, service, keys)).resolves.toBe("unavailable")
    expect(peekLinkSipa(stash)?.fragment).toBe(FRAGMENT)
  })

  it.each([
    [409, "link_claimed"],
    [400, "link_expired"],
    [400, "link_below_threshold"],
    [403, "link_funder_not_accepted"],
  ])("a %i %s refusal fails the claim and drops the link", async (status, error) => {
    stashLinkSipa(stash, FRAGMENT)
    const { service } = accountService({
      linkTicket,
      redeem: () => Promise.reject(refusal(status, error)),
    })
    await expect(redeemStashedLinkTicket(stash, service, keys)).rejects.toMatchObject({
      code: "registration.ticketRefused",
    })
    expect(peekLinkSipa(stash)).toBeNull()
  })

  it("a failure that is no refusal keeps the link for the retry", async () => {
    stashLinkSipa(stash, FRAGMENT)
    const { service } = accountService({
      linkTicket,
      redeem: () => Promise.reject(new WalletError("wallet.notReady")),
    })
    await expect(redeemStashedLinkTicket(stash, service, keys)).rejects.toMatchObject({
      code: "wallet.notReady",
    })
    expect(peekLinkSipa(stash)?.fragment).toBe(FRAGMENT)
  })
})
