import { beforeEach, describe, expect, it, vi } from "vitest"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { CLAIM_STASH_KEY, fixed, peekTicketSignup, stashTicketSignup } from "@obsidion/front-core"
import { tabStash } from "../../../../src/platform/storage/tabStash"
import type { WebWalletConfig } from "../../../../src/config/env"
import { answered } from "../../../support/query"

const h = vi.hoisted(() => ({
  redeem: vi.fn(),
}))

vi.mock("../../../../../wallet-features/src/flows/onboarding/goldenTicket", () => ({
  redeemGoldenTicketForLink: h.redeem,
}))

const { redeemLinkedGoldenTicket } = await import(
  "@obsidion/wallet-features/flows/onboarding/tagClaim"
)

const keys = {
  account: { getAddress: () => ({ toString: () => "0x1" }) },
  secretKey: { toString: () => "0x11" },
  authProvider: {},
  pubkeyHex: "0x22",
} as never

const config = { accountServiceUrl: "http://127.0.0.1:5060" } as WebWalletConfig
const wallet = { wallet: true } as never
// The active executor's withdrawal fee: 0.2 DAI.
const device = {
  page: {
    chain: { activeWithdrawalExecutor: answered({ fee: WITHDRAWAL_FEES.dai }) },
    platform: { storage: { tabStash } },
  },
  contractService: fixed("contractService", {}),
} as never
const DAI = 10n ** 18n
const ticket = () =>
  stashTicketSignup(tabStash, {
    fragment: "paylink-frag",
    threshold: (2n * DAI).toString(),
    schedule: { fee: (DAI / 2n).toString(), minDeposit: "0" },
  })

describe("redeemLinkedGoldenTicket", () => {
  beforeEach(() => {
    h.redeem.mockReset()
    sessionStorage.clear()
  })

  it("never reads a marker the hosting wizard did not hand in", async () => {
    ticket()
    await expect(redeemLinkedGoldenTicket(device, keys, config, wallet, null)).resolves.toBe("none")
    expect(h.redeem).not.toHaveBeenCalled()
  })

  it("throws when the ticket cannot be redeemed, naming the reason", async () => {
    ticket()
    const redeem = () =>
      redeemLinkedGoldenTicket(device, keys, config, wallet, peekTicketSignup(tabStash))
    h.redeem.mockResolvedValueOnce({ status: "below_threshold", amount: DAI })
    await expect(redeem()).rejects.toMatchObject({ code: "registration.ticketBelowThreshold" })
    h.redeem.mockResolvedValueOnce({ status: "cannot_cover", amount: DAI })
    await expect(redeem()).rejects.toMatchObject({ code: "registration.ticketCannotCover" })
  })

  it("prices the burn from the advertised schedule before the ticket is spent, and keeps the amount", async () => {
    ticket()
    h.redeem.mockImplementationOnce(
      async (args: {
        covers: (amount: bigint, advertised?: { fee: bigint; min: bigint }) => Promise<boolean>
      }) => {
        const advertised = { fee: DAI / 2n, min: 0n }
        // 0.5 fee + 0.01 remainder + 0.2 withdrawal fee = 0.71 DAI. No prover tip: gas never fails
        // a link here.
        expect(await args.covers((71n * DAI) / 100n, advertised)).toBe(false)
        expect(await args.covers((71n * DAI) / 100n + 1n, advertised)).toBe(true)
        // An unadvertised schedule prices nothing, so nothing is spent on it.
        expect(await args.covers(20n * DAI, undefined)).toBe(false)
        return { status: "created", amount: 20n * DAI }
      },
    )
    await expect(
      redeemLinkedGoldenTicket(device, keys, config, wallet, peekTicketSignup(tabStash)),
    ).resolves.toBe("redeemed")
    expect(peekTicketSignup(tabStash)?.amount).toBe((20n * DAI).toString())
    expect(sessionStorage.getItem(CLAIM_STASH_KEY)).toBe("paylink-frag")
  })
})
