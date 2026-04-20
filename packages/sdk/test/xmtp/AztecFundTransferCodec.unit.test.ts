import { describe, it, expect } from "vitest"
import {
  AztecFundTransferCodec,
  AztecFundTransferContentTypeId,
  CodecDecodeError,
  type AztecFundTransferContent,
} from "../../src/xmtp/index.js"

const CODEC = new AztecFundTransferCodec()

function validContent(overrides: Partial<AztecFundTransferContent> = {}): AztecFundTransferContent {
  return {
    senderTag: "alice",
    senderDisplayName: "Alice",
    noteHash: "0x1234567890abcdef",
    token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    tokenSymbol: "USDC",
    amount: "1000000",
    decimals: 6,
    memo: "thanks",
    networkId: "aztec-sandbox",
    ...overrides,
  }
}

describe("AztecFundTransferContentTypeId", () => {
  it("has the canonical obsidion.xyz identifier", () => {
    expect(AztecFundTransferContentTypeId.authorityId).toBe("obsidion.xyz")
    expect(AztecFundTransferContentTypeId.typeId).toBe("aztec-fund-transfer")
    expect(AztecFundTransferContentTypeId.versionMajor).toBe(1)
    expect(AztecFundTransferContentTypeId.versionMinor).toBe(0)
  })
})

describe("AztecFundTransferCodec.encode / decode", () => {
  it("roundtrips a full content payload", () => {
    const content = validContent()
    const encoded = CODEC.encode(content)
    expect(encoded.type).toBe(AztecFundTransferContentTypeId)
    expect(encoded.content).toBeInstanceOf(Uint8Array)
    expect(encoded.fallback).toMatch(/USDC/)

    const decoded = CODEC.decode(encoded)
    expect(decoded).toEqual(content)
  })

  it("roundtrips a minimal content payload (no optionals)", () => {
    const content = validContent({
      senderDisplayName: undefined,
      paylinkCommitment: undefined,
      tokenSymbol: undefined,
      memo: undefined,
    })
    const encoded = CODEC.encode(content)
    const decoded = CODEC.decode(encoded)
    expect(decoded.senderDisplayName).toBeUndefined()
    expect(decoded.paylinkCommitment).toBeUndefined()
    expect(decoded.tokenSymbol).toBeUndefined()
    expect(decoded.memo).toBeUndefined()
    expect(decoded.senderTag).toBe(content.senderTag)
    expect(decoded.amount).toBe(content.amount)
  })

  it("preserves paylinkCommitment when present", () => {
    const content = validContent({ paylinkCommitment: "0xabcdef0123456789" })
    const decoded = CODEC.decode(CODEC.encode(content))
    expect(decoded.paylinkCommitment).toBe("0xabcdef0123456789")
  })

  it("rejects an unknown field being smuggled in (Zod strips it silently by default, keeping known shape)", () => {
    // Zod's default is to allow extra fields on an object schema. We rely on that
    // for forward compatibility — a future v1.x minor version can add fields and
    // older clients will still decode them safely. Assert that behavior explicitly.
    const polluted = { ...validContent(), unknownField: "pollution" }
    const encoded = CODEC.encode(polluted as AztecFundTransferContent)
    const decoded = CODEC.decode(encoded) as AztecFundTransferContent & {
      unknownField?: string
    }
    expect(decoded.unknownField).toBeUndefined()
  })
})

describe("AztecFundTransferCodec.decode error paths", () => {
  it("throws CodecDecodeError on malformed JSON bytes", () => {
    expect(() =>
      CODEC.decode({
        type: AztecFundTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode("{not-json"),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when required fields are missing", () => {
    const incomplete = JSON.stringify({ senderTag: "alice" })
    expect(() =>
      CODEC.decode({
        type: AztecFundTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(incomplete),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when amount is not a numeric string", () => {
    const bad = JSON.stringify(validContent({ amount: "-10" as string }))
    expect(() =>
      CODEC.decode({
        type: AztecFundTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when memo exceeds the cap", () => {
    const bad = JSON.stringify(validContent({ memo: "x".repeat(501) }))
    expect(() =>
      CODEC.decode({
        type: AztecFundTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })
})

describe("AztecFundTransferCodec.fallback", () => {
  it("formats whole-token amounts correctly (decimals = 6, amount = 1000000)", () => {
    expect(CODEC.fallback(validContent({ amount: "1000000", decimals: 6 }))).toBe(
      "Sent 1 USDC on Aztec",
    )
  })

  it("formats fractional amounts correctly", () => {
    expect(CODEC.fallback(validContent({ amount: "1234567", decimals: 6 }))).toBe(
      "Sent 1.234567 USDC on Aztec",
    )
  })

  it("strips trailing zeros from the fractional portion", () => {
    expect(CODEC.fallback(validContent({ amount: "1500000", decimals: 6 }))).toBe(
      "Sent 1.5 USDC on Aztec",
    )
  })

  it("formats sub-unit amounts correctly (< 1 whole token)", () => {
    expect(CODEC.fallback(validContent({ amount: "500", decimals: 6 }))).toBe(
      "Sent 0.0005 USDC on Aztec",
    )
  })

  it("handles decimals = 0", () => {
    expect(CODEC.fallback(validContent({ amount: "42", decimals: 0 }))).toBe(
      "Sent 42 USDC on Aztec",
    )
  })

  it("falls back to 'tokens' when no tokenSymbol is provided", () => {
    expect(
      CODEC.fallback(validContent({ tokenSymbol: undefined, amount: "1000000", decimals: 6 })),
    ).toBe("Sent 1 tokens on Aztec")
  })
})

describe("AztecFundTransferCodec.shouldPush", () => {
  it("returns true so notification servers trigger APNs delivery", () => {
    expect(CODEC.shouldPush(validContent())).toBe(true)
  })
})

describe("AztecFundTransferCodec.encode validation", () => {
  it("rejects an invalid content at encode time rather than silently corrupting", () => {
    expect(() =>
      CODEC.encode(validContent({ amount: "not-a-number" as string })),
    ).toThrowError()
  })

  it("rejects an amount with a leading minus sign", () => {
    expect(() => CODEC.encode(validContent({ amount: "-1" as string }))).toThrowError()
  })
})
