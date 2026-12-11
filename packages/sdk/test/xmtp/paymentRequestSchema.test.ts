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

  const u128 = (1n << 128n) - 1n
  it.each([
    ["an any-amount request", { amountAtomic: "0" }, true],
    ["the largest u128 amount", { amountAtomic: u128.toString() }, true],
    ["an amount past u128", { amountAtomic: (u128 + 1n).toString() }, false],
    ["a 31-character tag", { requesterTag: "a".repeat(31) }, true],
    ["a 32-character tag", { requesterTag: "a".repeat(32) }, false],
    ["an Aztec address token", { token: `0x${"ab".repeat(32)}` }, true],
    ["a token past an Aztec address", { token: `0x${"ab".repeat(32)}a` }, false],
    ["a 66-character network id", { networkId: "n".repeat(66) }, true],
    ["a 67-character network id", { networkId: "n".repeat(67) }, false],
    [
      "a 60,000-character amount, token and network",
      {
        amountAtomic: "9".repeat(60_000),
        token: `0x${"a".repeat(59_998)}`,
        networkId: "n".repeat(60_000),
      },
      false,
    ],
    [
      "a tag padded to 100,007 characters",
      { requesterTag: `${" ".repeat(100_000)}mallory` },
      false,
    ],
  ])("decodes a request with %s only within the field caps", (_, fields, taken) => {
    expect(decodes({ ...request(requestId), ...fields })).toBe(taken ? requestId : undefined)
  })

  it.each([
    { kind: "request-declined" },
    { kind: "request-paid-another-way", method: 1 },
    { kind: "request-deposit-address", sipaAddress: `0x${"12".repeat(20)}` },
  ])("decodes a $kind signal only while its network id is within its cap", (signal) => {
    expect(decodes({ ...signal, requestId, networkId: "n".repeat(66) })).toBe(requestId)
    expect(decodes({ ...signal, requestId, networkId: "n".repeat(67) })).toBeUndefined()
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
    const cancelled = buildPaymentRequestCancelled({ requestId, networkId: "sandbox" })
    expect(cancelled).toEqual({
      kind: "request-cancelled",
      requestId,
      networkId: "sandbox",
    })
    expect(codec.decode(codec.encode(cancelled))).toEqual(cancelled)
    expect(codec.fallback(cancelled)).toBe("Request cancelled")
  })
})
