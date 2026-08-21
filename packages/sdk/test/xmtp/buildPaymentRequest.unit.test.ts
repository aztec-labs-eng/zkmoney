import { describe, expect, it } from "vitest"
import {
  buildPaymentRequest,
  buildPaymentRequestAccepted,
} from "../../src/xmtp/buildPaymentRequest.js"
import { AztecPaymentRequestContentSchema } from "../../src/xmtp/types.js"

const base = {
  requestId: "pot-invite-d1-alice",
  requesterTag: "creator",
  amountAtomic: "0",
  token: { address: "0xabc", symbol: "zkUSD", decimals: 6 },
  networkId: "aztec-sandbox",
}

describe("buildPaymentRequest pot fields", () => {
  it("carries the invite marker and the pot link on the wire", () => {
    const invite = buildPaymentRequest({ ...base, invite: "split-pot" })
    expect(invite).toMatchObject({ kind: "request", invite: "split-pot" })
    const share = buildPaymentRequest({ ...base, link: "https://w/link#frag" })
    expect(share).toMatchObject({ kind: "request", link: "https://w/link#frag" })
    // Both survive a schema round-trip (what the codec runs on encode AND decode).
    expect(AztecPaymentRequestContentSchema.parse(invite)).toEqual(invite)
    expect(AztecPaymentRequestContentSchema.parse(share)).toEqual(share)
  })

  it("omits absent optional fields instead of writing empty values", () => {
    const plain = buildPaymentRequest(base)
    expect("invite" in plain).toBe(false)
    expect("link" in plain).toBe(false)
  })

  it("rejects an oversized link", () => {
    expect(() => buildPaymentRequest({ ...base, link: "x".repeat(1601) })).toThrow()
  })
})

describe("buildPaymentRequestAccepted", () => {
  it("builds the tx-free accept signal", () => {
    const accepted = buildPaymentRequestAccepted({ requestId: "r1", networkId: "net" })
    expect(accepted).toEqual({ kind: "request-accepted", requestId: "r1", networkId: "net" })
    expect(AztecPaymentRequestContentSchema.parse(accepted)).toEqual(accepted)
  })
})
