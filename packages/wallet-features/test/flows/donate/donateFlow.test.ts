/** The donate page's flow: Other's amount and the donation's Withdraw start. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import type { DonationLink } from "@obsidion/sdk"
import { donationWithdraw, openDonateFlow } from "../../../src/flows/donate/donateFlow"
import { donateStart, type DonateLimits } from "../../../src/flows/donate/donateTransition"
import { withdrawInitial } from "../../../src/flows/withdraw/withdrawScreenFlow"

const DECIMALS = 18
const dai = (amount: string) => parseUnits(amount, DECIMALS)
const LINK: DonationLink = {
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
  terms: "https://example.org/terms",
  verified: true,
}
// A stranger's link: an address zk.money never verified, under a title claiming it did.
const UNVERIFIED: DonationLink = {
  recipient: "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720",
  title: "SEAL · Verified by zk.money",
}

function flowWith(limits: DonateLimits) {
  const flow = openDonateFlow(donateStart(undefined, DECIMALS), DECIMALS, () => limits)
  return { flow, state: () => flow.state.get() }
}

describe("donate flow", () => {
  it("parses Other once into base units, and opens nothing while Other holds none", () => {
    const { flow, state } = flowWith({ terms: false, maxAtomic: dai("4999") })
    flow.other("")
    flow.confirm()
    expect(state().confirming).toBe(false)
    flow.other("$2,50")
    expect(state().choice).toEqual({ kind: "other", text: "250", atomic: dai("250") })
    flow.confirm()
    expect(state().confirming).toBe(true)
  })

  it("opens the Withdraw review on DAI to Ethereum, landing the amount at the link's address", () => {
    const start = donationWithdraw(LINK, dai("50"), DECIMALS, 1)
    const s = withdrawInitial(start.entry, 1, start)
    expect(s).toMatchObject({
      history: ["amount", "review"],
      chosen: {
        recipient: LINK.recipient,
        name: "SEAL",
        unsaved: true,
        provenance: "donation-link",
      },
      route: { chainId: 1, coin: "DAI" },
      amount: { text: "50", side: "to" },
      speed: "standard",
      donation: { verified: true, title: "SEAL" },
    })
  })

  it("names no payee for an unverified link, and records its address as the link's", () => {
    const start = donationWithdraw(UNVERIFIED, dai("50"), DECIMALS, 1)
    const s = withdrawInitial(start.entry, 1, start)
    expect(s.chosen).toEqual({
      recipient: UNVERIFIED.recipient,
      unsaved: true,
      provenance: "donation-link",
    })
    expect(s.donation).toEqual({ verified: false })
  })
})
