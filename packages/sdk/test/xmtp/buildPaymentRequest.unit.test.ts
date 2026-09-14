import { describe, expect, it } from "vitest"
import {
  buildPaymentRequest,
  buildPaymentRequestAccepted,
  buildPotSignature,
  potSignatureRequestId,
} from "../../src/xmtp/buildPaymentRequest.js"
import {
  AztecPaymentRequestContentSchema,
  PAYMENT_REQUEST_LINK_MAX_LEN,
} from "../../src/xmtp/types.js"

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
    const plain = buildPaymentRequest({ ...base, requestId: "0x1234" })
    expect("invite" in plain).toBe(false)
    expect("link" in plain).toBe(false)
  })

  it("only a plain bill has to carry a field id — an invite or a pot message rides its row id", () => {
    // A bill's id lands in `Transfer.meta` on fulfilment, so it must be a field.
    expect(() => buildPaymentRequest(base)).toThrow(/BN254 field/)
    expect(buildPaymentRequest({ ...base, invite: "split-pot" }).requestId).toBe(base.requestId)
    expect(buildPaymentRequest({ ...base, link: "https://w/link#frag" }).requestId).toBe(
      base.requestId,
    )
    // Declining an invite echoes the invite's row id.
    expect(
      AztecPaymentRequestContentSchema.parse({
        kind: "request-declined",
        requestId: base.requestId,
        networkId: "n",
      }),
    ).toMatchObject({ requestId: base.requestId })
  })

  it("rejects an oversized link", () => {
    expect(() =>
      buildPaymentRequest({ ...base, link: "x".repeat(PAYMENT_REQUEST_LINK_MAX_LEN + 1) }),
    ).toThrow()
  })
})

describe("buildPaymentRequestAccepted", () => {
  it("builds the tx-free accept signal", () => {
    const accepted = buildPaymentRequestAccepted({ requestId: "r1", networkId: "net" })
    expect(accepted).toEqual({ kind: "request-accepted", requestId: "r1", networkId: "net" })
    expect(AztecPaymentRequestContentSchema.parse(accepted)).toEqual(accepted)
  })
})

const HEX64 = "0x" + "ab".repeat(64)

describe("pot payout mode and signing pubkey on the wire", () => {
  it("carries the invite's payout mode", () => {
    const invite = buildPaymentRequest({ ...base, invite: "split-pot", potMode: "creator-only" })
    expect(invite).toMatchObject({ potMode: "creator-only" })
    expect(AztecPaymentRequestContentSchema.parse(invite)).toEqual(invite)
    expect(() => buildPaymentRequest({ ...base, potMode: "nope" as never })).toThrow()
  })

  it("carries the joiner's signing pubkey on accept, lowercased, and rejects a malformed one", () => {
    const accepted = buildPaymentRequestAccepted({
      requestId: "pot-invite-d1-alice",
      networkId: "aztec-sandbox",
      signingPubkey: HEX64.toUpperCase().replace("0X", "0x"),
    })
    expect(accepted).toMatchObject({ kind: "request-accepted", signingPubkey: HEX64 })
    expect(() =>
      buildPaymentRequestAccepted({ requestId: "r", networkId: "n", signingPubkey: "0x1234" }),
    ).toThrow()
  })
})

describe("buildPotSignature", () => {
  const args = {
    potAddress: "0x" + "11".repeat(32),
    networkId: "aztec-sandbox",
    proposalHash: "0x" + "22".repeat(32),
    amountsAtomic: ["100000", 400000n],
    memberIndex: 1,
    senderTag: "bob",
    signature: HEX64,
  }

  it("builds a schema-valid payload with a deterministic per-slot request id", () => {
    const content = buildPotSignature(args)
    expect(content).toMatchObject({
      kind: "pot-signature",
      amountsAtomic: ["100000", "400000"],
      memberIndex: 1,
      senderTag: "bob",
      requestId: potSignatureRequestId(args.potAddress, args.proposalHash, 1),
    })
    expect(AztecPaymentRequestContentSchema.parse(content)).toEqual(content)
    expect(buildPotSignature(args).requestId).toBe(content.requestId)
  })

  it("rejects out-of-range slots, non-numeric amounts, and short signatures", () => {
    expect(() => buildPotSignature({ ...args, memberIndex: 10 })).toThrow()
    expect(() => buildPotSignature({ ...args, amountsAtomic: ["1.5", "2"] })).toThrow()
    expect(() => buildPotSignature({ ...args, amountsAtomic: ["1"] })).toThrow()
    expect(() => buildPotSignature({ ...args, signature: "0xab" })).toThrow()
  })
})
