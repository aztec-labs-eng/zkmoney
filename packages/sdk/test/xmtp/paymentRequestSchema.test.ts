import { describe, expect, it } from "vitest"

import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import { buildPaymentRequestCancelled } from "../../src/xmtp/buildPaymentRequest.js"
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

  it("carries a requester's cancel across the wire, with its own fallback text", () => {
    const codec = new AztecPaymentRequestCodec()
    const cancelled = buildPaymentRequestCancelled({ requestId: "0x0c", networkId: "sandbox" })
    expect(cancelled).toEqual({
      kind: "request-cancelled",
      requestId: "0x0c",
      networkId: "sandbox",
    })
    expect(codec.decode(codec.encode(cancelled))).toEqual(cancelled)
    expect(codec.fallback(cancelled)).toBe("Request cancelled")
  })
})
