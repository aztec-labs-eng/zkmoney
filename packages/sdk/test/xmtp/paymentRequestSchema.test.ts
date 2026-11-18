import { describe, expect, it } from "vitest"

import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import { buildPaymentRequestPaidAnotherWay } from "../../src/xmtp/buildPaymentRequest.js"
import { AztecPaymentRequestContentSchema } from "../../src/xmtp/types.js"

const request = (requestId: string) => ({
  kind: "request" as const,
  requestId,
  requesterTag: "alice",
  amountAtomic: "1",
  token: "0x01",
  decimals: 18,
  networkId: "sandbox",
})

describe("AztecPaymentRequestContentSchema", () => {
  it("rejects a 32-byte hex request id outside the BN254 field", () => {
    expect(
      AztecPaymentRequestContentSchema.safeParse(request(`0x${"ff".repeat(32)}`)).success,
    ).toBe(false)
  })
})

describe("AztecPaymentRequestCodec", () => {
  it("carries a paid-another-way claim and keeps the payer out of the fallback text", () => {
    const codec = new AztecPaymentRequestCodec()
    const claim = buildPaymentRequestPaidAnotherWay({
      requestId: "0x2a",
      networkId: "sandbox",
      payerTag: "bob",
    })
    const encoded = codec.encode(claim)
    expect(codec.decode(encoded)).toEqual(claim)
    expect(encoded.fallback).not.toContain("bob")
  })
})
