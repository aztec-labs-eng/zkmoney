import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import {
  fromTransferEventMessage,
  toTransferEventMessage,
  OFFCHAIN_EVENT_CIPHERTEXT_LEN,
} from "../../src/xmtp/index.js"
import type { TokenTransferEventMessage } from "../../src/services/TokenService.js"

const RECIPIENT = AztecAddress.fromStringUnsafe(
  "0x00000000000000000000000000000000000000000000000000000000feedface",
)
const CONTRACT = AztecAddress.fromStringUnsafe(
  "0x00000000000000000000000000000000000000000000000000000000deadbeef",
)
const TX = TxHash.fromString("0x00" + "ab".repeat(31))
const SAMPLE_CIPHERTEXT = Array.from(
  { length: OFFCHAIN_EVENT_CIPHERTEXT_LEN },
  (_, index) => new Fr(BigInt(index + 1)),
)

function sampleMessage(
  overrides: Partial<TokenTransferEventMessage> = {},
): TokenTransferEventMessage {
  return {
    ciphertext: SAMPLE_CIPHERTEXT,
    recipient: RECIPIENT,
    contractAddress: CONTRACT,
    txHash: TX,
    anchorBlockTimestamp: 1715000000n,
    blockNumber: 12345,
    ...overrides,
  }
}

describe("fromTransferEventMessage", () => {
  it("encodes Fr ciphertext entries as canonical 0x-prefixed hex", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    expect(encoded.ciphertext).toHaveLength(OFFCHAIN_EVENT_CIPHERTEXT_LEN)
    for (const hex of encoded.ciphertext) {
      expect(hex).toMatch(/^0x[0-9a-f]+$/)
    }
    expect(encoded.ciphertext[0]).toBe(new Fr(0x01n).toString())
  })

  it("encodes AztecAddress and TxHash via their toString()", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    expect(encoded.recipient).toBe(RECIPIENT.toString())
    expect(encoded.contractAddress).toBe(CONTRACT.toString())
    expect(encoded.txHash).toBe(TX.toString())
  })

  it("encodes anchorBlockTimestamp as a stringified bigint (no precision loss for large values)", () => {
    // 2^70 is far beyond Number.MAX_SAFE_INTEGER (~2^53).
    const big = 2n ** 70n
    const encoded = fromTransferEventMessage(
      sampleMessage({ anchorBlockTimestamp: big }),
    )
    expect(encoded.anchorBlockTimestamp).toBe(big.toString())
    // Sanity-check the bigint really exceeds safe-int territory.
    expect(big > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true)
  })

  it("passes blockNumber through unchanged", () => {
    expect(fromTransferEventMessage(sampleMessage()).blockNumber).toBe(12345)
  })
})

describe("toTransferEventMessage", () => {
  it("hydrates Fr ciphertext entries from hex strings", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    const hydrated = toTransferEventMessage(encoded)
    expect(hydrated.ciphertext).toHaveLength(OFFCHAIN_EVENT_CIPHERTEXT_LEN)
    expect(hydrated.ciphertext[0]).toBeInstanceOf(Fr)
    expect(hydrated.ciphertext[0].equals(new Fr(0x01n))).toBe(true)
    expect(hydrated.ciphertext[1].equals(new Fr(0x02n))).toBe(true)
  })

  it("hydrates AztecAddress and TxHash", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    const hydrated = toTransferEventMessage(encoded)
    expect(hydrated.recipient.equals(RECIPIENT)).toBe(true)
    expect(hydrated.contractAddress.equals(CONTRACT)).toBe(true)
    expect(hydrated.txHash.equals(TX)).toBe(true)
  })

  it("hydrates anchorBlockTimestamp back into a bigint (round-trip preserves large values)", () => {
    const big = 2n ** 70n
    const encoded = fromTransferEventMessage(
      sampleMessage({ anchorBlockTimestamp: big }),
    )
    const hydrated = toTransferEventMessage(encoded)
    expect(typeof hydrated.anchorBlockTimestamp).toBe("bigint")
    expect(hydrated.anchorBlockTimestamp).toBe(big)
  })

  it("preserves blockNumber as a number", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    const hydrated = toTransferEventMessage(encoded)
    expect(hydrated.blockNumber).toBe(12345)
  })
})

describe("round trip", () => {
  it("fromTransferEventMessage ∘ toTransferEventMessage is the identity on a well-formed message", () => {
    const original = sampleMessage()
    const hydrated = toTransferEventMessage(fromTransferEventMessage(original))

    expect(hydrated.ciphertext).toHaveLength(original.ciphertext.length)
    for (let i = 0; i < original.ciphertext.length; i++) {
      expect(hydrated.ciphertext[i].equals(original.ciphertext[i])).toBe(true)
    }
    expect(hydrated.recipient.equals(original.recipient)).toBe(true)
    expect(hydrated.contractAddress.equals(original.contractAddress)).toBe(true)
    expect(hydrated.txHash.equals(original.txHash)).toBe(true)
    expect(hydrated.anchorBlockTimestamp).toBe(original.anchorBlockTimestamp)
    expect(hydrated.blockNumber).toBe(original.blockNumber)
  })
})

describe("toTransferEventMessage — error paths", () => {
  it("throws when a ciphertext entry is malformed hex", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    const corrupted = { ...encoded, ciphertext: ["0xab", "not-hex"] }
    expect(() => toTransferEventMessage(corrupted)).toThrow()
  })

  it("throws when recipient is not a valid AztecAddress hex string", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    const corrupted = { ...encoded, recipient: "0xnotaddress" }
    expect(() => toTransferEventMessage(corrupted)).toThrow()
  })

  it("throws when anchorBlockTimestamp is not a parseable bigint", () => {
    const encoded = fromTransferEventMessage(sampleMessage())
    const corrupted = { ...encoded, anchorBlockTimestamp: "abc" }
    expect(() => toTransferEventMessage(corrupted)).toThrow()
  })
})
