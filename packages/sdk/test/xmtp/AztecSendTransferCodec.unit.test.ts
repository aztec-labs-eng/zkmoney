import { describe, it, expect } from "vitest"
import {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  CodecDecodeError,
  OFFCHAIN_EVENT_CIPHERTEXT_LEN,
  type AztecSendTransferContent,
} from "../../src/xmtp/index.js"

const CODEC = new AztecSendTransferCodec()

/** Returns a length-OFFCHAIN_EVENT_CIPHERTEXT_LEN hex array for fixtures. */
function paddedCiphertextHex(): string[] {
  return Array.from({ length: OFFCHAIN_EVENT_CIPHERTEXT_LEN }, (_, i) =>
    `0x${(i + 1).toString(16).padStart(2, "0")}`,
  )
}

function validOffchainEvent(): NonNullable<AztecSendTransferContent["offchainEvent"]> {
  return {
    ciphertext: paddedCiphertextHex(),
    recipient: "0x00000000000000000000000000000000000000000000000000000000feedface",
    contractAddress: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    txHash: "0x00" + "ab".repeat(31),
    anchorBlockTimestamp: "1715000000",
    blockNumber: 12345,
  }
}

function validContent(overrides: Partial<AztecSendTransferContent> = {}): AztecSendTransferContent {
  return {
    senderTag: "alice",
    token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    tokenSymbol: "USDC",
    amount: "1000000",
    decimals: 6,
    memo: "thanks",
    networkId: "aztec-sandbox",
    ...overrides,
  }
}

describe("AztecSendTransferContentTypeId", () => {
  it("has the canonical obsidion.xyz identifier", () => {
    expect(AztecSendTransferContentTypeId.authorityId).toBe("obsidion.xyz")
    expect(AztecSendTransferContentTypeId.typeId).toBe("aztec-send-transfer")
    expect(AztecSendTransferContentTypeId.versionMajor).toBe(1)
    expect(AztecSendTransferContentTypeId.versionMinor).toBe(1)
  })
})

describe("AztecSendTransferCodec.encode / decode", () => {
  it("roundtrips a content payload with offchainEvent populated", () => {
    const content = validContent({ offchainEvent: validOffchainEvent() })
    const encoded = CODEC.encode(content)
    expect(encoded.type).toBe(AztecSendTransferContentTypeId)
    expect(encoded.content).toBeInstanceOf(Uint8Array)
    expect(encoded.fallback).toMatch(/USDC/)

    const decoded = CODEC.decode(encoded)
    expect(decoded).toEqual(content)
    expect(decoded.offchainEvent).toEqual(validOffchainEvent())
  })

  it("roundtrips a minimal content payload (no optionals)", () => {
    const content = validContent({
      tokenSymbol: undefined,
      memo: undefined,
    })
    const encoded = CODEC.encode(content)
    const decoded = CODEC.decode(encoded)
    expect(decoded.tokenSymbol).toBeUndefined()
    expect(decoded.memo).toBeUndefined()
    expect(decoded.offchainEvent).toBeUndefined()
    expect(decoded.senderTag).toBe(content.senderTag)
    expect(decoded.amount).toBe(content.amount)
  })

  it("preserves a large stringified bigint timestamp without precision loss", () => {
    // 10^20 is > Number.MAX_SAFE_INTEGER (~9.007 * 10^15).
    const big = "100000000000000000000"
    const content = validContent({
      offchainEvent: { ...validOffchainEvent(), anchorBlockTimestamp: big },
    })
    const decoded = CODEC.decode(CODEC.encode(content))
    expect(decoded.offchainEvent?.anchorBlockTimestamp).toBe(big)
  })

  it("strips an unknown field on decode (forward-compat behavior of Zod object schemas)", () => {
    const polluted = { ...validContent(), unknownField: "pollution" }
    const encoded = CODEC.encode(polluted as AztecSendTransferContent)
    const decoded = CODEC.decode(encoded) as AztecSendTransferContent & {
      unknownField?: string
    }
    expect(decoded.unknownField).toBeUndefined()
  })
})

describe("AztecSendTransferCodec.decode error paths", () => {
  it("throws CodecDecodeError on malformed JSON bytes", () => {
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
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
        type: AztecSendTransferContentTypeId,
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
        type: AztecSendTransferContentTypeId,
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
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it(`throws CodecDecodeError when offchainEvent.ciphertext length !== ${OFFCHAIN_EVENT_CIPHERTEXT_LEN}`, () => {
    // Too short
    const tooShort = JSON.stringify(
      validContent({
        offchainEvent: { ...validOffchainEvent(), ciphertext: ["0x01"] },
      }),
    )
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(tooShort),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)

    // Too long (length + 1)
    const tooLong = JSON.stringify(
      validContent({
        offchainEvent: {
          ...validOffchainEvent(),
          ciphertext: [...paddedCiphertextHex(), "0xff"],
        },
      }),
    )
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(tooLong),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)

    // Empty
    const empty = JSON.stringify(
      validContent({ offchainEvent: { ...validOffchainEvent(), ciphertext: [] } }),
    )
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(empty),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when offchainEvent.ciphertext contains non-hex", () => {
    const polluted = paddedCiphertextHex()
    polluted[3] = "not-hex"
    const bad = JSON.stringify(
      validContent({
        offchainEvent: { ...validOffchainEvent(), ciphertext: polluted },
      }),
    )
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when offchainEvent.anchorBlockTimestamp is non-numeric", () => {
    const bad = JSON.stringify(
      validContent({
        offchainEvent: { ...validOffchainEvent(), anchorBlockTimestamp: "abc" },
      }),
    )
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when offchainEvent.blockNumber is negative", () => {
    const bad = JSON.stringify(
      validContent({ offchainEvent: { ...validOffchainEvent(), blockNumber: -1 } }),
    )
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })
})

describe("AztecSendTransferCodec.fallback", () => {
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

describe("AztecSendTransferCodec.shouldPush", () => {
  it("returns true so notification servers trigger APNs delivery", () => {
    expect(CODEC.shouldPush(validContent())).toBe(true)
  })
})

describe("AztecSendTransferCodec.encode validation", () => {
  it("rejects an invalid content at encode time rather than silently corrupting", () => {
    expect(() =>
      CODEC.encode(validContent({ amount: "not-a-number" as string })),
    ).toThrowError()
  })

  it("rejects an amount with a leading minus sign", () => {
    expect(() => CODEC.encode(validContent({ amount: "-1" as string }))).toThrowError()
  })
})
