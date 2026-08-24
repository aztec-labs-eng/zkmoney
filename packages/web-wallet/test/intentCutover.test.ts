import { describe, expect, it } from "vitest"
import type { Hex, PublicClient } from "viem"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import {
  INTENT_SCHEME,
  cutoverActionFor,
  readIntentStackLive,
} from "../src/features/onboarding/intentCutover"
import { joinIntentHash, splitIntentHash } from "../src/features/intents/contract"

const IMPL = `0x${"5a".repeat(20)}`
const REGISTRY = `0x${"e4".repeat(20)}` as `0x${string}`

const clientAnswering = (impl: string | Error): PublicClient =>
  ({
    readContract: async () => {
      if (impl instanceof Error) throw impl
      return impl
    },
  }) as unknown as PublicClient

const record = (over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord =>
  ({
    account: `0x${"aa".repeat(20)}`,
    tag: "taga",
    nameHash: `0x${"11".repeat(32)}` as Hex,
    l2Address: `0x${"22".repeat(32)}` as Hex,
    l1ChainId: 31337,
    sipaAddress: `0x${"c3".repeat(20)}`,
    beneficiaryId: 1,
    depositToken: `0x${"d4".repeat(20)}` as Hex,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: 1,
    ...over,
  }) as PendingRegistrationRecord

describe("readIntentStackLive", () => {
  it("fails closed on a pre-intents registry (the getter reverts)", async () => {
    expect(await readIntentStackLive(clientAnswering(new Error("execution reverted")), REGISTRY)).toBe(
      false,
    )
  })

  it("stays off on a zero or malformed implementation", async () => {
    expect(await readIntentStackLive(clientAnswering(`0x${"00".repeat(20)}`), REGISTRY)).toBe(false)
    expect(await readIntentStackLive(clientAnswering("not-an-address"), REGISTRY)).toBe(false)
  })

  it("arms on a live deposit implementation", async () => {
    expect(await readIntentStackLive(clientAnswering(IMPL), REGISTRY)).toBe(true)
  })
})

describe("cutoverActionFor", () => {
  it("does nothing while the intent stack is not deployed", () => {
    expect(cutoverActionFor(record(), false)).toBeNull()
  })

  it("re-derives a clean legacy record once the stack is live", () => {
    expect(cutoverActionFor(record(), true)).toBe("rederive")
  })

  it("never re-derives a record money touched, a terminal one, or a current-scheme one", () => {
    expect(cutoverActionFor(record({ fundedAt: 5 }), true)).toBeNull()
    expect(cutoverActionFor(record({ phase: "confirmed" }), true)).toBeNull()
    expect(cutoverActionFor(record({ derivation: { scheme: INTENT_SCHEME } }), true)).toBeNull()
  })
})

describe("intent hash limbs (mirror)", () => {
  it("split and join round-trip a full 256-bit keccak word", () => {
    const hash = `0x${"ab".repeat(16)}${"cd".repeat(16)}` as Hex
    const { hi, lo } = splitIntentHash(hash)
    expect(hi).toBe(BigInt(`0x${"ab".repeat(16)}`))
    expect(lo).toBe(BigInt(`0x${"cd".repeat(16)}`))
    expect(joinIntentHash(hi, lo)).toBe(hash)
  })

  it("joins zero limbs to the zero hash a plain deposit carries", () => {
    expect(joinIntentHash(0n, 0n)).toBe(`0x${"00".repeat(32)}`)
  })
})
