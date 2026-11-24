import { describe, expect, it } from "vitest"
import { goldenTicketBurn, goldenTicketCoverage } from "../../../src/oxide/goldenTicketFunding"
import { ticketSignupFunding } from "../../../src/engine/paylinks/ticketOffer"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const figures = {
  schedule: { fee: dai(0.5), min: 0n },
  proverTip: dai(0.4),
  withdrawalFee: dai(0.1),
}

describe("ticketSignupFunding", () => {
  it("prices the burn, and leaves the note's cover unknown until its amount is", () => {
    const funding = ticketSignupFunding(figures)
    expect(funding.burn).toEqual(
      goldenTicketBurn(figures.schedule, figures.proverTip, figures.withdrawalFee),
    )
    expect(funding.coverage).toBeUndefined()
  })

  it("prices what a note of known amount leaves after the burn", () => {
    const funding = ticketSignupFunding({ ...figures, paylink: dai(3) })
    expect(funding.coverage).toEqual(
      goldenTicketCoverage(dai(3), figures.schedule, figures.proverTip, figures.withdrawalFee),
    )
  })
})
