import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import {
  buildAztecSendTransfer,
  AztecSendTransferCodec,
  OFFCHAIN_EVENT_CIPHERTEXT_LEN,
  type BuildAztecSendTransferArgs,
} from "../../src/xmtp/index.js"
import type { TokenTransferEventMessage } from "../../src/services/TokenService.js"

/** Build a fixture ciphertext padded to the schema-required length. */
function paddedCiphertext(): Fr[] {
  return Array.from({ length: OFFCHAIN_EVENT_CIPHERTEXT_LEN }, (_, i) => new Fr(BigInt(i + 1)))
}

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
    ...overrides,
  }
}

function sampleEvent(): TokenTransferEventMessage {
  return {
    ciphertext: paddedCiphertext(),
    recipient: AztecAddress.fromStringUnsafe(
      "0x00000000000000000000000000000000000000000000000000000000feedface",
    ),
    contractAddress: AztecAddress.fromStringUnsafe(
      "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    ),
    txHash: TxHash.fromString("0x00" + "ab".repeat(31)),
    anchorBlockTimestamp: 1715000000n,
    blockNumber: 12345,
  }
}

describe("buildAztecSendTransfer — happy path", () => {
  it("builds a content payload with every optional field populated", () => {
    const content = buildAztecSendTransfer(
      args({
        memo: "thanks for the coffee",
        offchainEvent: sampleEvent(),
      }),
    )
    expect(content.senderTag).toBe("alice")
    expect(content.token).toBe(
      "0x00000000000000000000000000000000000000000000000000000000deadbeef",
    )
    expect(content.tokenSymbol).toBe("USDC")
    expect(content.amount).toBe("1000000")
    expect(content.decimals).toBe(6)
    expect(content.memo).toBe("thanks for the coffee")
    expect(content.networkId).toBe("aztec-sandbox")
    expect(content.offchainEvent).toBeDefined()
    expect(content.offchainEvent?.txHash).toBe("0x00" + "ab".repeat(31))
    expect(content.offchainEvent?.blockNumber).toBe(12345)
    expect(content.offchainEvent?.anchorBlockTimestamp).toBe("1715000000")
    expect(content.offchainEvent?.ciphertext).toEqual(
      paddedCiphertext().map((fr) => fr.toString()),
    )
    expect(content.offchainEvent?.ciphertext).toHaveLength(OFFCHAIN_EVENT_CIPHERTEXT_LEN)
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

  it("omits offchainEvent when not provided", () => {
    const content = buildAztecSendTransfer(args())
    expect("offchainEvent" in content).toBe(false)
  })
})

describe("buildAztecSendTransfer — hex normalization", () => {
  it("normalizes the token address (adds 0x, lowercases)", () => {
    const content = buildAztecSendTransfer(
      args({ token: { address: "DEADBEEF", decimals: 18 } }),
    )
    expect(content.token).toBe("0xdeadbeef")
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
})

describe("buildAztecSendTransfer — codec roundtrip", () => {
  it("builds content (no offchainEvent) that the codec can encode + decode without loss", () => {
    const content = buildAztecSendTransfer(args({ memo: "first send" }))
    const codec = new AztecSendTransferCodec()
    const roundtripped = codec.decode(codec.encode(content))
    expect(roundtripped).toEqual(content)
  })

  it("builds content with offchainEvent that the codec can encode + decode without loss", () => {
    const content = buildAztecSendTransfer(
      args({ memo: "with event", offchainEvent: sampleEvent() }),
    )
    const codec = new AztecSendTransferCodec()
    const roundtripped = codec.decode(codec.encode(content))
    expect(roundtripped).toEqual(content)
    expect(roundtripped.offchainEvent?.blockNumber).toBe(12345)
  })
})
