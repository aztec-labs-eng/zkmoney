// @vitest-environment node
/** The split a link is offered for an unfunded registration it may pay, beside the bound review's. */
import { describe, expect, it } from "vitest"
import type { RegistrationTerms } from "@obsidion/front-core/headless"
import { linkDepositQuote, reviewQuote } from "../../../src/flows/paylink/claimFlow"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const SCHEDULE = { fee: dai(4.25), min: dai(0.15) }
const FEE = dai(0.2)
const figures = { schedule: SCHEDULE, paylink: dai(6), proverTip: 0n, withdrawalFee: FEE }

describe("the split of a deposit a link may pay", () => {
  it.each([
    ["waived", true, 0n],
    ["priced", false, dai(3.75)],
  ])("prices a %s tag as the review does once the link is bound", (_, feeWaived, tagFee) => {
    const terms: RegistrationTerms = {
      deadline: 1,
      fee: SCHEDULE.fee.toString(),
      minDeposit: SCHEDULE.min.toString(),
      feeWaived,
    }
    const offered = linkDepositQuote({ ...figures, terms })
    expect(offered.tagWaived).toBe(feeWaived)
    expect(offered.tagFee).toBe(tagFee)
    // The rest of the signed fee is the network's, beside the withdrawal fee.
    expect(offered.networkFee).toBe(SCHEDULE.fee - tagFee + FEE)
    const bound = reviewQuote({
      quoting: true,
      live: { tip: figures.proverTip, fee: FEE },
      terms: { ...terms, paylinkDeposit: true },
      schedule: SCHEDULE,
      paylink: figures.paylink,
    })
    expect(offered).toEqual(bound)
  })
})
