import { describe, expect, it } from "vitest"
import {
  buildPaymentRequest,
  buildPaymentRequestAccepted,
  buildPotJoin,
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
  const proposal = {
    action: "close" as const,
    salt: "0x" + "33".repeat(32),
    validUntil: 1_790_000_000,
    legs: [{ to: "0x" + "44".repeat(32), amountAtomic: "50" }],
    shares: ["100000", "400000"],
    debits: ["0", "0"],
  }
  const args = {
    potAddress: "0x" + "11".repeat(32),
    networkId: "aztec-sandbox",
    proposalHash: "0x" + "22".repeat(32),
    proposal,
    memberIndex: 1,
    senderTag: "bob",
    signature: HEX64,
  }

  it("builds a schema-valid payload with a deterministic per-slot request id", () => {
    const content = buildPotSignature(args)
    expect(content).toMatchObject({
      kind: "pot-signature",
      proposal,
      memberIndex: 1,
      senderTag: "bob",
      requestId: potSignatureRequestId(args.potAddress, args.proposalHash, 1),
    })
    expect(AztecPaymentRequestContentSchema.parse(content)).toEqual(content)
    expect(buildPotSignature(args).requestId).toBe(content.requestId)
    expect(buildPotSignature({ ...args, bundleId: "b1" })).toMatchObject({ bundleId: "b1" })
  })

  it("carries a savings move with its build inputs and a group settle binding", () => {
    const savings = {
      ...proposal,
      action: "savings-out" as const,
      legs: [],
      shares: ["0", "0"],
      savings: {
        l1Executor: "0x" + "ab".repeat(20),
        userPayloadHash: "0x" + "55".repeat(32),
        amountAtomic: "1000",
        meta: ["0x" + "00".repeat(32)],
        build: {
          direction: "out" as const,
          nonce: "3",
          escrowTip: "1",
          releaseTip: "2",
          fpcCut: "3",
          factory: "0x" + "cd".repeat(20),
          recoveryAccount: "0x" + "00".repeat(20),
        },
      },
    }
    expect(buildPotSignature({ ...args, proposal: savings })).toMatchObject({ proposal: savings })
    const settles = { ...proposal, settles: { groupId: "g1", round: "r1" } }
    expect(buildPotSignature({ ...args, proposal: settles })).toMatchObject({ proposal: settles })
  })

  it("keeps a savings setting through the schema, which every member hashes", () => {
    const setting = {
      ...proposal,
      action: "savings-setting" as const,
      legs: [],
      shares: ["0", "0"],
      setting: { on: false, seq: 4 },
    }
    const content = buildPotSignature({ ...args, proposal: setting })
    expect(AztecPaymentRequestContentSchema.parse(content)).toMatchObject({ proposal: setting })
    expect(() =>
      buildPotSignature({ ...args, proposal: { ...setting, setting: { on: true, seq: -1 } } }),
    ).toThrow()
  })

  it("rejects out-of-range slots, malformed proposals, and short signatures", () => {
    expect(() => buildPotSignature({ ...args, memberIndex: 10 })).toThrow()
    expect(() =>
      buildPotSignature({ ...args, proposal: { ...proposal, shares: ["1.5", "2"] } }),
    ).toThrow()
    expect(() => buildPotSignature({ ...args, proposal: { ...proposal, shares: ["1"] } })).toThrow()
    const leg = proposal.legs[0]!
    expect(() =>
      buildPotSignature({ ...args, proposal: { ...proposal, legs: [leg, leg, leg] } }),
    ).toThrow()
    expect(() =>
      buildPotSignature({ ...args, proposal: { ...proposal, action: "distribute" as never } }),
    ).toThrow()
    expect(() => buildPotSignature({ ...args, signature: "0xab" })).toThrow()
  })

  it("no longer decodes the payout-list shape", () => {
    const { proposal: _, ...rest } = buildPotSignature(args) as Record<string, unknown>
    expect(
      AztecPaymentRequestContentSchema.safeParse({ ...rest, amountsAtomic: ["1", "2"] }).success,
    ).toBe(false)
  })
})

describe("buildPotJoin", () => {
  const args = {
    potAddress: "0x" + "11".repeat(32),
    networkId: "aztec-sandbox",
    memberIndex: 2,
    member: "0x" + "AA".repeat(32),
    l1Account: "0x" + "BB".repeat(20),
    senderTag: "carol",
    signature: HEX64,
  }

  it("builds a lowercased attestation with one request id per pot and slot", () => {
    const content = buildPotJoin(args)
    expect(content).toMatchObject({
      kind: "pot-join",
      memberIndex: 2,
      member: "0x" + "aa".repeat(32),
      l1Account: "0x" + "bb".repeat(20),
    })
    expect(buildPotJoin(args).requestId).toBe(content.requestId)
    expect(buildPotJoin({ ...args, memberIndex: 1 }).requestId).not.toBe(content.requestId)
  })

  it("rejects a bad slot, L1 account or signature", () => {
    expect(() => buildPotJoin({ ...args, memberIndex: 10 })).toThrow()
    expect(() => buildPotJoin({ ...args, l1Account: "0x1234" })).toThrow()
    expect(() => buildPotJoin({ ...args, signature: "0xab" })).toThrow()
  })
})
