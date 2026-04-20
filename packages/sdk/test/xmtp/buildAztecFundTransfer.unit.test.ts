import { describe, it, expect } from "vitest"
import {
  buildAztecFundTransfer,
  AztecFundTransferCodec,
  type BuildAztecFundTransferArgs,
} from "../../src/xmtp/index.js"

function args(overrides: Partial<BuildAztecFundTransferArgs> = {}): BuildAztecFundTransferArgs {
  return {
    senderTag: "alice",
    noteHash: "0xabcdef0123456789",
    token: {
      address: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
      symbol: "USDC",
      decimals: 6,
    },
    amountAtomic: "1000000",
    networkId: "aztec-sandbox",
    ...overrides,
  }
}

describe("buildAztecFundTransfer — happy path", () => {
  it("builds a content payload with every optional field populated", () => {
    const content = buildAztecFundTransfer(
      args({
        senderDisplayName: "Alice",
        paylinkCommitment: "0xdeadbeef",
        memo: "thanks for the coffee",
      }),
    )
    expect(content).toEqual({
      senderTag: "alice",
      senderDisplayName: "Alice",
      noteHash: "0xabcdef0123456789",
      paylinkCommitment: "0xdeadbeef",
      token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
      tokenSymbol: "USDC",
      amount: "1000000",
      decimals: 6,
      memo: "thanks for the coffee",
      networkId: "aztec-sandbox",
    })
  })

  it("accepts a bigint amount and serializes to a decimal string", () => {
    const content = buildAztecFundTransfer(args({ amountAtomic: 10n ** 9n }))
    expect(content.amount).toBe("1000000000")
  })
})

describe("buildAztecFundTransfer — optional field omission", () => {
  it("omits senderDisplayName when not provided (not an empty string)", () => {
    const content = buildAztecFundTransfer(args())
    expect(content.senderDisplayName).toBeUndefined()
    expect("senderDisplayName" in content).toBe(false)
  })

  it("omits paylinkCommitment when not provided", () => {
    const content = buildAztecFundTransfer(args())
    expect("paylinkCommitment" in content).toBe(false)
  })

  it("omits tokenSymbol when not provided", () => {
    const content = buildAztecFundTransfer(
      args({ token: { address: "0xdeadbeef", decimals: 6 } }),
    )
    expect("tokenSymbol" in content).toBe(false)
  })

  it("omits memo when empty or absent (not an empty string)", () => {
    expect("memo" in buildAztecFundTransfer(args())).toBe(false)
    expect("memo" in buildAztecFundTransfer(args({ memo: "" }))).toBe(false)
  })
})

describe("buildAztecFundTransfer — hex normalization", () => {
  it("adds a 0x prefix when missing from noteHash", () => {
    const content = buildAztecFundTransfer(args({ noteHash: "abcdef0123456789" }))
    expect(content.noteHash).toBe("0xabcdef0123456789")
  })

  it("lowercases hex input", () => {
    const content = buildAztecFundTransfer(args({ noteHash: "0xABCDEF01" }))
    expect(content.noteHash).toBe("0xabcdef01")
  })

  it("normalizes the token address", () => {
    const content = buildAztecFundTransfer(
      args({ token: { address: "DEADBEEF", decimals: 18 } }),
    )
    expect(content.token).toBe("0xdeadbeef")
  })

  it("normalizes paylinkCommitment when provided", () => {
    const content = buildAztecFundTransfer(args({ paylinkCommitment: "FEEDFACE" }))
    expect(content.paylinkCommitment).toBe("0xfeedface")
  })
})

describe("buildAztecFundTransfer — validation", () => {
  it("throws when the amount is not a non-negative integer string", () => {
    expect(() => buildAztecFundTransfer(args({ amountAtomic: "-10" }))).toThrow()
    expect(() => buildAztecFundTransfer(args({ amountAtomic: "1.5" }))).toThrow()
    expect(() => buildAztecFundTransfer(args({ amountAtomic: "not-a-number" }))).toThrow()
  })

  it("throws when noteHash is not hex", () => {
    expect(() => buildAztecFundTransfer(args({ noteHash: "plain-text" }))).toThrow()
  })

  it("throws when memo exceeds the 500-char schema cap", () => {
    expect(() => buildAztecFundTransfer(args({ memo: "x".repeat(501) }))).toThrow()
  })

  it("throws when networkId is empty", () => {
    expect(() => buildAztecFundTransfer(args({ networkId: "" }))).toThrow()
  })

  it("throws when senderTag is empty", () => {
    expect(() => buildAztecFundTransfer(args({ senderTag: "" }))).toThrow()
  })
})

describe("buildAztecFundTransfer — codec roundtrip", () => {
  it("builds content that the codec can encode + decode without loss", () => {
    const content = buildAztecFundTransfer(
      args({
        senderDisplayName: "Alice",
        memo: "first send",
      }),
    )
    const codec = new AztecFundTransferCodec()
    const roundtripped = codec.decode(codec.encode(content))
    expect(roundtripped).toEqual(content)
  })
})
