/** The comparison the product's claim rests on: one account in both proofs, and our own reference. */

import { describe, expect, it } from "vitest"

import { join, type InvoiceSide } from "../src/pay/join"
import type { PayoutStatement } from "../src/pay/payoutProof"

const invoice: InvoiceSide = {
  ibanHash: 0xabcn,
  commitment: 0x123n,
  minorUnits: 31240n,
  currency: "EUR",
}

const payout = (over: Partial<PayoutStatement> = {}): PayoutStatement => ({
  bridgeKeyHash: 1n,
  ibanHash: 0xabcn,
  addressLength: 42,
  address: [],
  depositAddressHash: 2n,
  commitment: 0x123n,
  destinationMinor: 31240n,
  destinationCurrency: "EUR",
  sourceAmount: 0n,
  sourceCurrency: "usdc",
  sourceRail: "ethereum",
  ...over,
})

describe("the join", () => {
  it("agrees when both proofs name one account and the reference is ours", () => {
    expect(join(invoice, payout())).toEqual({ agrees: true })
  })

  it("names the account when the provider pays somebody else", () => {
    expect(join(invoice, payout({ ibanHash: 0xdefn }))).toMatchObject({
      agrees: false,
      on: "account",
      invoice: "0xabc",
      payout: "0xdef",
    })
  })

  // A transfer minted for another invoice to the same supplier is a valid proof about the right
  // account. The reference is what refuses it.
  it("refuses a transfer minted for another intent", () => {
    expect(join(invoice, payout({ commitment: 0x456n }))).toMatchObject({
      agrees: false,
      on: "reference",
      invoice: "0x123",
      payout: "0x456",
    })
  })

  // Under a fixed output the payee receives what the destination names. A transfer for another
  // figure pays the wrong amount however well its account and reference agree.
  it("names the amount when the transfer delivers another figure", () => {
    expect(join(invoice, payout({ destinationMinor: 31200n }))).toEqual({
      agrees: false,
      on: "amount",
      invoice: "312.40 EUR",
      payout: "312.00 EUR",
    })
  })

  it("names the currency when the transfer delivers in another one", () => {
    expect(join(invoice, payout({ destinationCurrency: "USD" }))).toEqual({
      agrees: false,
      on: "currency",
      invoice: "EUR",
      payout: "USD",
    })
  })

  it("compares the currency as a code, whatever case the reader offered", () => {
    expect(join({ ...invoice, currency: "eur" }, payout())).toEqual({ agrees: true })
  })
})
