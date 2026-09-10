/** The comparison the product's claim rests on, including the two halves it did not used to make. */

import { describe, expect, it } from "vitest"

import { join, type InvoiceSide } from "../src/pay/join"
import type { PayoutProof } from "../src/pay/payoutProof"

const invoice: InvoiceSide = { ibanHash: 0xabcn, amountMinor: 10195n, currency: "EUR" }

const payout = (over: Partial<PayoutProof> = {}): PayoutProof => ({
  dueKeyHash: 1n,
  ibanHash: 0xabcn,
  addressLength: 42,
  address: [],
  depositAddressHash: 2n,
  amountMinor: 10195n,
  currency: "EUR",
  executeMs: 0,
  proveMs: 0,
  verifyMs: 0,
  ...over,
})

describe("the join", () => {
  it("agrees when the account, the amount and the currency all match", () => {
    expect(join(invoice, payout())).toEqual({ agrees: true })
  })

  it("names the account when the provider pays somebody else", () => {
    const verdict = join(invoice, payout({ ibanHash: 0xdefn }))
    expect(verdict).toMatchObject({ agrees: false, on: "account" })
  })

  // The gap the payout circuit's amount closed: same supplier, same currency, a fraction of the
  // money. Before the destination amount was published this compared equal.
  it("refuses a transfer to the right account for the wrong amount", () => {
    const verdict = join(invoice, payout({ amountMinor: 100n }))
    expect(verdict).toMatchObject({ agrees: false, on: "amount", invoice: "10195", payout: "100" })
  })

  it("refuses the right number in the wrong money", () => {
    const verdict = join(invoice, payout({ currency: "USD" }))
    expect(verdict).toMatchObject({ agrees: false, on: "currency", invoice: "EUR", payout: "USD" })
  })
})
