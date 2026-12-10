import { describe, expect, it } from "vitest"

import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import {
  buildPaymentRequest,
  buildPaymentRequestCancelled,
  buildPaymentRequestDepositAddress,
  buildPaymentRequestPaidAnotherWay,
} from "../../src/xmtp/buildPaymentRequest.js"
import { AztecPaymentRequestContentSchema, CodecDecodeError } from "../../src/xmtp/types.js"

const request = (requestId: string) => ({
  kind: "request" as const,
  requestId,
  requesterTag: "alice",
  amountAtomic: "1",
  token: "0x01",
  decimals: 18,
  networkId: "sandbox",
})

const decodes = (content: object) => {
  const codec = new AztecPaymentRequestCodec()
  const bytes = new TextEncoder().encode(JSON.stringify(content))
  try {
    return codec.decode({ type: codec.contentType, parameters: {}, content: bytes }).requestId
  } catch (error) {
    expect(error).toBeInstanceOf(CodecDecodeError)
    return undefined
  }
}

describe("AztecPaymentRequestContentSchema", () => {
  it.each([
    ["canonical", `0x0${"f".repeat(63)}`, true],
    ["case-only", `0x0${"F".repeat(63)}`, true],
    ["short", "0x1", false],
    ["63-digit", `0x${"f".repeat(63)}`, false],
    ["zero", "0x0", false],
    ["padded zero", `0x${"0".repeat(64)}`, false],
    ["outside the field", `0x${"ff".repeat(32)}`, false],
  ])("takes a %s request id only when Transfer.meta reads it back", (_, requestId, taken) => {
    const declined = { kind: "request-declined", requestId, networkId: "sandbox" }
    expect(decodes(request(requestId))).toBe(taken ? requestId : undefined)
    expect(decodes(declined)).toBe(taken ? requestId : undefined)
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
