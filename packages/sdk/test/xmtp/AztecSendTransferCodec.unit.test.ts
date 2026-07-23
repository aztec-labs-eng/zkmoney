import { describe, it, expect } from "vitest"
import {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  CodecDecodeError,
  type AztecSendTransferContent,
} from "../../src/xmtp/index.js"

const CODEC = new AztecSendTransferCodec()

const SAMPLE_TX_HASH = "0x00" + "ab".repeat(31)

function validContent(overrides: Partial<AztecSendTransferContent> = {}): AztecSendTransferContent {
  return {
    senderTag: "alice",
    token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    tokenSymbol: "BOLD",
    amount: "1000000",
    decimals: 6,
    memo: "thanks",
    networkId: "aztec-sandbox",
    txHash: SAMPLE_TX_HASH,
    ...overrides,
  }
}

describe("AztecSendTransferContentTypeId", () => {
  it("identifies as obsidion.xyz/aztec-send-transfer version 2.0", () => {
    expect(AztecSendTransferContentTypeId.authorityId).toBe("obsidion.xyz")
    expect(AztecSendTransferContentTypeId.typeId).toBe("aztec-send-transfer")
    expect(AztecSendTransferContentTypeId.versionMajor).toBe(2)
    expect(AztecSendTransferContentTypeId.versionMinor).toBe(0)
  })
})

describe("AztecSendTransferCodec.encode / decode", () => {
  it("roundtrips a 2.0 content payload with all optionals populated", () => {
    const content = validContent()
    const encoded = CODEC.encode(content)
    expect(encoded.type).toBe(AztecSendTransferContentTypeId)
    expect(encoded.content).toBeInstanceOf(Uint8Array)
    expect(encoded.fallback).toMatch(/BOLD/)

    const decoded = CODEC.decode(encoded)
    expect(decoded).toEqual(content)
    expect(decoded.txHash).toBe(SAMPLE_TX_HASH)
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
    expect(decoded.senderTag).toBe(content.senderTag)
    expect(decoded.amount).toBe(content.amount)
    expect(decoded.txHash).toBe(SAMPLE_TX_HASH)
  })

  it("strips an unknown field on decode (forward-compat behavior of Zod object schemas)", () => {
    const polluted = { ...validContent(), unknownField: "pollution" }
    const encoded = CODEC.encode(polluted as AztecSendTransferContent)
    const decoded = CODEC.decode(encoded) as AztecSendTransferContent & {
      unknownField?: string
    }
    expect(decoded.unknownField).toBeUndefined()
  })

  it("strips the legacy 1.1 offchainEvent field on decode", () => {
    // Wire backward-incompatibility: legacy 1.1 senders included
    // `offchainEvent`. Zod's default strip behaviour drops the field on
    // decode without throwing, so an in-flight 1.1 payload that somehow
    // reaches the 2.0 codec doesn't crash — it just loses the legacy
    // field. (In practice XMTP dispatches by content-type id, so 1.1
    // messages never reach this codec at all.)
    const polluted = JSON.stringify({
      ...validContent(),
      offchainEvent: { ciphertext: ["0x01"], blockNumber: 1 },
    })
    const decoded = CODEC.decode({
      type: AztecSendTransferContentTypeId,
      parameters: {},
      content: new TextEncoder().encode(polluted),
      fallback: "x",
    }) as AztecSendTransferContent & { offchainEvent?: unknown }
    expect(decoded.offchainEvent).toBeUndefined()
    expect(decoded.txHash).toBe(SAMPLE_TX_HASH)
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

  it("throws CodecDecodeError when txHash is missing", () => {
    const noTxHash = JSON.stringify({
      senderTag: "alice",
      token: "0xdeadbeef",
      amount: "1000",
      decimals: 6,
      networkId: "aztec-sandbox",
    })
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(noTxHash),
        fallback: "x",
      }),
    ).toThrowError(CodecDecodeError)
  })

  it("throws CodecDecodeError when txHash is not a hex string", () => {
    const bad = JSON.stringify(validContent({ txHash: "not-hex" }))
    expect(() =>
      CODEC.decode({
        type: AztecSendTransferContentTypeId,
        parameters: {},
        content: new TextEncoder().encode(bad),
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
})

describe("AztecSendTransferCodec.fallback", () => {
  it("formats whole-token amounts correctly (decimals = 6, amount = 1000000)", () => {
    expect(CODEC.fallback(validContent({ amount: "1000000", decimals: 6 }))).toBe(
      "Sent 1 BOLD on Aztec",
    )
  })

  it("formats fractional amounts correctly", () => {
    expect(CODEC.fallback(validContent({ amount: "1234567", decimals: 6 }))).toBe(
      "Sent 1.234567 BOLD on Aztec",
    )
  })

  it("strips trailing zeros from the fractional portion", () => {
    expect(CODEC.fallback(validContent({ amount: "1500000", decimals: 6 }))).toBe(
      "Sent 1.5 BOLD on Aztec",
    )
  })

  it("formats sub-unit amounts correctly (< 1 whole token)", () => {
    expect(CODEC.fallback(validContent({ amount: "500", decimals: 6 }))).toBe(
      "Sent 0.0005 BOLD on Aztec",
    )
  })

  it("handles decimals = 0", () => {
    expect(CODEC.fallback(validContent({ amount: "42", decimals: 0 }))).toBe(
      "Sent 42 BOLD on Aztec",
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

  it("rejects an empty or malformed txHash at encode time", () => {
    expect(() => CODEC.encode(validContent({ txHash: "" }))).toThrowError()
    expect(() => CODEC.encode(validContent({ txHash: "not-hex" }))).toThrowError()
  })
})
