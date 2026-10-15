import { describe, expect, it } from "vitest"
import { tagChangeQuote } from "../../src/oxide/goldenTicketFunding"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const SCHEDULE = { fee: dai(4.25), min: dai(0.15) }
const CUTS = { withdrawalCut: dai(0.1), depositCut: dai(0.1) }
const PRICES = { ask: dai(5), sweepFee: dai(0.5) }

describe("tagChangeQuote", () => {
  it("burns the registration slice and sends the rest", () => {
    const quote = tagChangeQuote(dai(20), SCHEDULE, CUTS, 0n, PRICES)
    // SIPA target: the 4.25 fee plus the 0.15 minimum, plus the withdrawal cut and the 0.1 relayer tip.
    expect(quote.slice).toBe(dai(4.6))
    expect(quote.transfer).toBe(dai(15.4))
    expect(quote.slice + quote.transfer).toBe(dai(20))
    expect(quote.covers).toBe(true)
  })

  it("prices the modal rows", () => {
    expect(tagChangeQuote(dai(20), SCHEDULE, CUTS, dai(0.25), PRICES).rows).toEqual({
      tagPrice: dai(5),
      networkFee: dai(1.05),
      thenSent: dai(15.15),
    })
  })

  it("takes the prover tip from the transfer", () => {
    const quote = tagChangeQuote(dai(20), SCHEDULE, CUTS, dai(1), PRICES)
    expect(quote.slice).toBe(dai(5.6))
    expect(quote.transfer).toBe(dai(14.4))
  })

  it("refuses a balance that leaves nothing to send", () => {
    expect(tagChangeQuote(dai(4.6), SCHEDULE, CUTS, 0n, PRICES).covers).toBe(false)
    expect(tagChangeQuote(dai(4.6) + 1n, SCHEDULE, CUTS, 0n, PRICES).covers).toBe(true)
    expect(tagChangeQuote(dai(1), SCHEDULE, CUTS, 0n, PRICES).covers).toBe(false)
  })
})
