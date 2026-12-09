import { describe, expect, it } from "vitest"

import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import {
  buildPaymentRequest,
  buildPaymentRequestDepositAddress,
  buildPaymentRequestPaidAnotherWay,
} from "../../src/xmtp/buildPaymentRequest.js"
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

  const requestId = `0x${"01".repeat(32)}`

  it("carries the way a payer says they paid by, and the address they were shown", () => {
    const codec = new AztecPaymentRequestCodec()
    const paid = buildPaymentRequestPaidAnotherWay({ requestId, networkId: "sandbox", method: 3 })
    const address = buildPaymentRequestDepositAddress({
      requestId,
      networkId: "sandbox",
      sipaAddress: `0x${"ab".repeat(20)}`,
    })
    expect(codec.decode(codec.encode(paid))).toEqual(paid)
    expect(codec.decode(codec.encode(address))).toEqual(address)
    expect(codec.fallback(paid)).toBe("Paid another way")
    expect(codec.fallback(address)).toBe("Payment request")
  })

  it("carries a split share's marker, and a field a wallet doesn't know is dropped, not refused", () => {
    const codec = new AztecPaymentRequestCodec()
    const args = {
      requestId,
      requesterTag: "alice",
      amountAtomic: 1n,
      token: { address: "0x01", decimals: 18 },
      networkId: "sandbox",
    }
    expect(codec.decode(codec.encode(buildPaymentRequest({ ...args, splitShare: true })))).toEqual({
      ...request(requestId),
      splitShare: true,
    })
    expect(buildPaymentRequest(args)).not.toHaveProperty("splitShare")
    expect(
      AztecPaymentRequestContentSchema.parse({ ...request(requestId), laterField: { index: 2 } }),
    ).toEqual(request(requestId))
  })

  it("rejects a way with no id and an address that is not an L1 address", () => {
    expect(() =>
      buildPaymentRequestPaidAnotherWay({ requestId, networkId: "sandbox", method: 0 }),
    ).toThrow()
    expect(() =>
      buildPaymentRequestDepositAddress({ requestId, networkId: "sandbox", sipaAddress: "0x01" }),
    ).toThrow()
  })
})
