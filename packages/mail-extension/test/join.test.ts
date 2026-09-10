/** The comparison the product's claim rests on: one account in both proofs, and our own reference. */

import { describe, expect, it } from "vitest"

import { join, type InvoiceSide } from "../src/pay/join"
import type { PayoutProof } from "../src/pay/payoutProof"

const invoice: InvoiceSide = { ibanHash: 0xabcn, commitment: 0x123n }

const payout = (over: Partial<PayoutProof> = {}): PayoutProof => ({
  bridgeKeyHash: 1n,
  ibanHash: 0xabcn,
  addressLength: 42,
  address: [],
  depositAddressHash: 2n,
  commitment: 0x123n,
  executeMs: 0,
  proveMs: 0,
  verifyMs: 0,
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
})
