import { describe, expect, it } from "vitest"
import { ticketSignupFunding } from "@obsidion/front-core/headless"
import { paylinkSignupQuote } from "../../src/paylink/paylinkSignupQuote"

/** A quote over front-core's funding of the same figures, as the views price one. */
const priced = (figures: Omit<Parameters<typeof paylinkSignupQuote>[0], "funding">) =>
  paylinkSignupQuote({ ...figures, funding: ticketSignupFunding(figures) })

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const TICKET = { fee: dai(0.5), min: 0n }
/** What the burn pays its deployment's fee jar. */
const FEE = dai(0.2)

describe("paylinkSignupQuote", () => {
  it("burns the withdrawal fee, keeps the rest now and the return later", () => {
    const quote = priced({
      paylink: dai(3),
      schedule: TICKET,
      proverTip: 0n,
      withdrawalFee: FEE,
    })
    expect(quote.burn).toBe(dai(0.71))
    // The burn's dust slice comes back with the sweep, but at a cent it is folded into the network
    // fee rather than shown as funds owed back.
    expect(quote.returned).toBe(0n)
    expect(quote.youReceive).toBe(dai(2.29))
    expect(quote.eventual).toBe(dai(2.3))
    expect(quote.covers).toBe(true)
    expect(quote.tagWaived).toBe(true)
    expect(quote.tagFee).toBe(0n)
    // The signed fee, the withdrawal fee and the dust.
    expect(quote.networkFee).toBe(dai(0.5) + FEE + dai(0.01))
    expect(quote.provingFee).toBe(0n)
    // Every row accounts for the note: what is kept and what leaves.
    expect(
      quote.youReceive! + quote.returned + quote.tagFee + quote.networkFee + quote.provingFee,
    ).toBe(dai(3))
  })

  it("takes a committed prover tip from what the note leaves, on its own line", () => {
    const quote = priced({
      paylink: dai(3),
      schedule: TICKET,
      proverTip: dai(0.4),
      withdrawalFee: FEE,
    })
    expect(quote.burn).toBe(dai(1.11))
    expect(quote.youReceive).toBe(dai(1.89))
    expect(quote.eventual).toBe(dai(1.9))
    expect(quote.networkFee).toBe(dai(0.5) + FEE + dai(0.01))
    expect(quote.provingFee).toBe(dai(0.4))
    expect(
      quote.youReceive! + quote.returned + quote.tagFee + quote.networkFee + quote.provingFee,
    ).toBe(dai(3))
    expect(
      priced({
        paylink: dai(1.11),
        schedule: TICKET,
        proverTip: dai(0.4),
        withdrawalFee: FEE,
      }).covers,
    ).toBe(false)
  })

  it("does not cover a note at or below the burn, and prices no coverage without an amount", () => {
    const at = (paylink: bigint) =>
      priced({ paylink, schedule: TICKET, proverTip: 0n, withdrawalFee: FEE }).covers
    expect(at(dai(0.71))).toBe(false)
    expect(at(dai(0.71) + 1n)).toBe(true)
    const unknown = priced({ schedule: TICKET, proverTip: 0n, withdrawalFee: FEE })
    expect(unknown.covers).toBeUndefined()
    expect(unknown.youReceive).toBeUndefined()
    expect(unknown.burn).toBe(dai(0.71))
  })

  it("names a standard fee's part above 0.50 as the tag's price, and that 0.50 as the network's", () => {
    const paid = priced({
      paylink: dai(6),
      schedule: { fee: dai(4.25), min: 0n },
      proverTip: 0n,
      withdrawalFee: FEE,
    })
    expect(paid.tagWaived).toBe(false)
    expect(paid.tagFee).toBe(dai(3.75))
    expect(paid.networkFee).toBe(dai(0.5) + FEE + dai(0.01))
    expect(paid.youReceive! + paid.tagFee + paid.networkFee).toBe(dai(6))
  })

  it("frees a ticket's tag at any signed fee, its whole fee the network's", () => {
    const ticket = priced({
      paylink: dai(3),
      schedule: { fee: dai(0.7), min: 0n },
      proverTip: 0n,
      withdrawalFee: FEE,
      ticket: true,
    })
    expect(ticket.tagWaived).toBe(true)
    expect(ticket.tagFee).toBe(0n)
    expect(ticket.networkFee).toBe(dai(0.7) + FEE + dai(0.01))
    expect(ticket.youReceive! + ticket.networkFee).toBe(dai(3))
  })

  it("funds a signed minimum once, and names it as returned", () => {
    const quote = priced({
      paylink: dai(3),
      schedule: { fee: dai(0.5), min: dai(1) },
      proverTip: 0n,
      withdrawalFee: FEE,
    })
    expect(quote.burn).toBe(dai(1.7))
    // Real funds held until the sweep, not dust: it is a row of its own, off the network fee.
    expect(quote.returned).toBe(dai(1))
    expect(quote.networkFee).toBe(dai(0.5) + FEE)
    expect(quote.eventual).toBe(dai(2.3))
    expect(quote.youReceive! + quote.returned + quote.networkFee + quote.provingFee).toBe(dai(3))
  })
})
