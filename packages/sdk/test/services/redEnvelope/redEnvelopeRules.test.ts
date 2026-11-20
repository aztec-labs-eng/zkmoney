import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { DRAND_EVMNET_GENESIS, targetRound } from "../../../src/services/doubler/doublerGame.js"
import {
  assertEnvelopeTerms,
  claimMarkerNullifier,
  claimNoteFields,
  claimOrder,
  claimRandom,
  decodeMessage,
  encodeMessage,
  MAX_MESSAGE_BYTES,
  MAX_SHARES,
  nextBatch,
  openedNoteFields,
  SHARE_UNIT,
  splitShare,
} from "../../../src/services/redEnvelope/redEnvelopeRules.js"
import type { RedEnvelopeParams } from "../../../src/services/redEnvelope/types.js"

const address = (n: bigint) => AztecAddress.fromBigIntUnsafe(n)
const ENVELOPE = address(0xe1e7n)
const CONFIG = { drandGenesis: DRAND_EVMNET_GENESIS, settleDelay: 3n }

// drand evmnet round 1000: BEACONS[0] of doubler_contract/src/test/vectors.nr.
const SIG_X = [
  0x857d0a9559ddd216ca31a286f6a8ccn,
  0x5996329504d3a56b482d9222bf7205n,
  0x6fdn,
] as const
const SIG_Y = [0x32c76dea88a777b39bcf3cac5fdbd6n, 0xf021aac2f13553fb164f62bc3a5can, 0xa12n] as const

describe("the contract's rules", () => {
  // The same vectors as red_envelope's `rules_match_the_wallet` test: either side drifting fails.
  it("draws, marks and splits as the contract does", async () => {
    const recipient = address(0x1234n)
    const random = await claimRandom(SIG_X, SIG_Y, recipient)
    expect(random).toBe(0x230da3b10dcdead8d252101a0b89c99en)
    expect((await claimMarkerNullifier(ENVELOPE, recipient)).toString()).toBe(
      (
        await siloNullifier(
          ENVELOPE,
          new Fr(0x2731dc925cf4250e7823a45c0d786ae33ea9ea7f461cd01706a092daee792316n),
        )
      ).toString(),
    )
    expect(splitShare(1000n, 3, 10n, 12345n)).toBe(40n)
    expect(splitShare(1000n, 3, 10n, random)).toBe(410n)
    expect(splitShare(10000n, 5, 1n, random)).toBe(3103n)
  })

  it("gives the last share the rest and a claim after it nothing", () => {
    expect(splitShare(777n, 1, 10n, 5n)).toBe(777n)
    expect(splitShare(777n, 0, 10n, 5n)).toBe(0n)
  })

  it.each([0n, 1n, 65n, 66n, 2n ** 128n - 1n])(
    "keeps a share in whole units, below twice the average, leaving a unit a share (random %s)",
    (random) => {
      for (let left = 2; left <= 6; left++) {
        const share = splitShare(1000n, left, 10n, random)
        expect(share % 10n).toBe(0n)
        expect(share).toBeGreaterThanOrEqual(10n)
        expect(share).toBeLessThanOrEqual((2n * 1000n) / BigInt(left))
        expect(1000n - share).toBeGreaterThanOrEqual(10n * BigInt(left - 1))
      }
    },
  )

  it("orders claims by the block they were built on, then by claim address", () => {
    const claims = [
      { recipient: address(9n), anchor: 7 },
      { recipient: address(3n), anchor: 8 },
      { recipient: address(2n), anchor: 7 },
    ]
    expect(claims.sort(claimOrder).map((c) => [c.anchor, c.recipient.toBigInt()])).toEqual([
      [7, 2n],
      [7, 9n],
      [8, 3n],
    ])
  })
})

describe("nextBatch", () => {
  const claims = [1n, 2n, 3n, 4n, 5n].map((n) => ({ recipient: address(n), anchor: Number(n) }))
  const landed = (timestamp: bigint, block: number) => ({ timestamp, block })

  it("takes four claims, padded with zeros, with the round after the latest of their blocks", () => {
    const at = DRAND_EVMNET_GENESIS + 300n
    const two = nextBatch(CONFIG, claims.slice(0, 2), [landed(at + 9n, 11), landed(at, 10)])
    expect(two?.recipients.map((r) => r.toBigInt())).toEqual([1n, 2n, 0n, 0n])
    expect(two?.blocks).toEqual([11, 10, 0, 0])
    expect(two?.round).toBe(targetRound(CONFIG, at + 9n))

    const four = nextBatch(
      CONFIG,
      claims,
      claims.map((_, i) => landed(at + BigInt(i), 10 + i)),
    )
    expect(four?.recipients.map((r) => r.toBigInt())).toEqual([1n, 2n, 3n, 4n])
    expect(four?.round).toBe(targetRound(CONFIG, at + 3n))
  })

  it("has no batch with nothing waiting, or before every claim in it has landed", () => {
    expect(nextBatch(CONFIG, [], [])).toBeUndefined()
    expect(nextBatch(CONFIG, claims.slice(0, 2), [landed(DRAND_EVMNET_GENESIS, 1)])).toBeUndefined()
  })
})

describe("notes", () => {
  it("reads Claim and Opened notes in their structs' order", () => {
    expect(claimNoteFields([new Fr(0xabcn), new Fr(42n)])).toEqual({
      recipient: address(0xabcn),
      anchor: 42,
    })
    expect(openedNoteFields([new Fr(0xabcn), new Fr(500n), new Fr(3n)])).toEqual({
      recipient: address(0xabcn),
      amount: 500n,
      seq: 3,
    })
  })

  it("refuses a note of another shape", () => {
    expect(() => claimNoteFields([new Fr(1n)])).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
    expect(() => openedNoteFields([new Fr(1n), new Fr(2n)])).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})

describe("terms", () => {
  const terms = (overrides: Partial<RedEnvelopeParams> = {}): RedEnvelopeParams => ({
    total: 10n * SHARE_UNIT,
    shares: 3,
    message: "恭喜发财",
    ttlSeconds: 86_400,
    ...overrides,
  })

  it("round-trips a message, multi-byte text and the longest included", () => {
    for (const message of ["", "恭喜发财, red envelope! 🧧", "a".repeat(MAX_MESSAGE_BYTES)]) {
      const fields = encodeMessage(message)
      expect(fields).toHaveLength(3)
      expect(decodeMessage(fields.map((f) => f.toBigInt()))).toBe(message)
    }
  })

  it("accepts terms open would take", () => {
    expect(() => assertEnvelopeTerms(terms())).not.toThrow()
    expect(() => assertEnvelopeTerms(terms({ total: SHARE_UNIT, shares: 1 }))).not.toThrow()
  })

  it.each<[string, Partial<RedEnvelopeParams>]>([
    ["no share", { shares: 0 }],
    ["too many shares", { shares: MAX_SHARES + 1 }],
    ["a fraction of a share", { shares: 1.5 }],
    ["part of a cent", { total: 10n * SHARE_UNIT + 1n }],
    ["less than a cent a share", { total: 2n * SHARE_UNIT, shares: 3 }],
    ["no time to claim", { ttlSeconds: 0 }],
    ["a message too long", { message: "a".repeat(MAX_MESSAGE_BYTES + 1) }],
  ])("refuses %s", (_, overrides) => {
    expect(() => assertEnvelopeTerms(terms(overrides))).toThrow(
      expect.objectContaining({ code: "redEnvelope.invalidTerms" }),
    )
  })
})
