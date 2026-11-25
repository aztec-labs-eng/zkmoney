/** The donate page's flow: Other's amount, Donate on the latest limits, and the donation's Withdraw start. */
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

  it("confirms on the latest render's limits", () => {
    const limits: DonateLimits = { terms: false, maxAtomic: dai("10") }
    const { flow, state } = flowWith(limits)
    flow.confirm()
    expect(state().confirming).toBe(false)
    limits.maxAtomic = dai("4999")
    flow.confirm()
    expect(state().confirming).toBe(true)
  })

  it("opens the Withdraw review on DAI to Ethereum, landing the amount at the link's address", () => {
    const start = donationWithdraw(LINK, dai("50"), DECIMALS, 1)
    const s = withdrawInitial(start.entry, 1, start)
    expect(s).toMatchObject({
      history: ["amount", "review"],
      chosen: { recipient: LINK.recipient, name: "SEAL", unsaved: true },
      route: { chainId: 1, coin: "DAI" },
      amount: { text: "50", side: "to" },
      speed: "standard",
      donation: { title: "SEAL", terms: LINK.terms },
    })
  })
})
