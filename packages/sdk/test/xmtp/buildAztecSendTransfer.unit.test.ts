import { describe, it, expect } from "vitest"
import {
  buildAztecSendTransfer,
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  type BuildAztecSendTransferArgs,
} from "../../src/xmtp/index.js"

const SAMPLE_TX_HASH = "0x00" + "ab".repeat(31)

function args(overrides: Partial<BuildAztecSendTransferArgs> = {}): BuildAztecSendTransferArgs {
  return {
    senderTag: "alice",
    token: {
      address: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
      symbol: "USDC",
      decimals: 6,
    },
    amountAtomic: "1000000",
    networkId: "aztec-sandbox",
    txHash: SAMPLE_TX_HASH,
    ...overrides,
  }
}

describe("AztecSendTransferContentTypeId", () => {
  it("identifies as version 2.0", () => {
    expect(AztecSendTransferContentTypeId.versionMajor).toBe(2)
    expect(AztecSendTransferContentTypeId.versionMinor).toBe(0)
    expect(AztecSendTransferContentTypeId.authorityId).toBe("obsidion.xyz")
    expect(AztecSendTransferContentTypeId.typeId).toBe("aztec-send-transfer")
  })
})

describe("buildAztecSendTransfer — happy path", () => {
  it("builds a content payload with every optional field populated", () => {
    const content = buildAztecSendTransfer(args({ memo: "thanks for the coffee" }))
    expect(content.senderTag).toBe("alice")
    expect(content.token).toBe(
      "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    )
    expect(content.tokenSymbol).toBe("USDC")
    expect(content.amount).toBe("1000000")
    expect(content.decimals).toBe(6)
    expect(content.memo).toBe("thanks for the coffee")
    expect(content.networkId).toBe("aztec-sandbox")
    expect(content.txHash).toBe(SAMPLE_TX_HASH)
    // offchainEvent was removed from the 2.0 schema.
    expect("offchainEvent" in content).toBe(false)
  })

  it("accepts a bigint amount and serializes to a decimal string", () => {
    const content = buildAztecSendTransfer(args({ amountAtomic: 10n ** 9n }))
    expect(content.amount).toBe("1000000000")
  })
})

describe("buildAztecSendTransfer — optional field omission", () => {
  it("omits tokenSymbol when not provided", () => {
    const content = buildAztecSendTransfer(
      args({ token: { address: "0xdeadbeef", decimals: 6 } }),
    )
    expect("tokenSymbol" in content).toBe(false)
  })

  it("omits memo when empty or absent (not an empty string)", () => {
    expect("memo" in buildAztecSendTransfer(args())).toBe(false)
    expect("memo" in buildAztecSendTransfer(args({ memo: "" }))).toBe(false)
  })
})

describe("buildAztecSendTransfer — hex normalization", () => {
  it("normalizes the token address (adds 0x, lowercases)", () => {
    const content = buildAztecSendTransfer(
      args({ token: { address: "DEADBEEF", decimals: 18 } }),
    )
    expect(content.token).toBe("0xdeadbeef")
  })

  it("normalizes the txHash (adds 0x, lowercases)", () => {
    const content = buildAztecSendTransfer(args({ txHash: "AB".repeat(32) }))
    expect(content.txHash).toBe("0x" + "ab".repeat(32))
  })
})

describe("buildAztecSendTransfer — validation", () => {
  it("throws when the amount is not a non-negative integer string", () => {
    expect(() => buildAztecSendTransfer(args({ amountAtomic: "-10" }))).toThrow()
    expect(() => buildAztecSendTransfer(args({ amountAtomic: "1.5" }))).toThrow()
    expect(() => buildAztecSendTransfer(args({ amountAtomic: "not-a-number" }))).toThrow()
  })

  it("throws when memo exceeds the 500-char schema cap", () => {
    expect(() => buildAztecSendTransfer(args({ memo: "x".repeat(501) }))).toThrow()
  })

  it("throws when networkId is empty", () => {
    expect(() => buildAztecSendTransfer(args({ networkId: "" }))).toThrow()
  })

  it("throws when senderTag is empty", () => {
    expect(() => buildAztecSendTransfer(args({ senderTag: "" }))).toThrow()
  })

  it("throws when txHash is empty or malformed", () => {
    expect(() => buildAztecSendTransfer(args({ txHash: "" }))).toThrow()
    expect(() => buildAztecSendTransfer(args({ txHash: "not-hex" }))).toThrow()
  })
})

describe("buildAztecSendTransfer — codec roundtrip", () => {
  it("builds 2.0 content that the codec can encode + decode without loss", () => {
    const content = buildAztecSendTransfer(args({ memo: "first send" }))
    const codec = new AztecSendTransferCodec()
    const roundtripped = codec.decode(codec.encode(content))
    expect(roundtripped).toEqual(content)
    expect(roundtripped.txHash).toBe(SAMPLE_TX_HASH)
  })

  it("rejects a payload that smuggles an extra offchainEvent field", () => {
    // The 2.0 schema does not allow `offchainEvent`. Build a valid base,
    // then mutate with a strayed field; the codec's decode-time parse
    // should drop it (Zod default is strip), but we assert the round-trip
    // does not preserve it.
    const valid = buildAztecSendTransfer(args())
    const polluted = { ...valid, offchainEvent: { ciphertext: ["0x00"] } } as unknown as
      typeof valid
    const codec = new AztecSendTransferCodec()
    const roundtripped = codec.decode(codec.encode(polluted))
    expect("offchainEvent" in roundtripped).toBe(false)
  })
})
