import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import {
  INTENT_SCHEME,
  cutoverActionFor,
  intentStackLive,
} from "../src/features/onboarding/intentCutover"

const IMPL = `0x${"5a".repeat(20)}`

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

describe("intentStackLive", () => {
  it("is off until the manifest carries a live per-intent implementation", () => {
    expect(intentStackLive({})).toBe(false)
    expect(intentStackLive({ registry: `0x${"e4".repeat(20)}` })).toBe(false)
    expect(intentStackLive({ registrationSIPAImplementation: `0x${"00".repeat(20)}` })).toBe(false)
    expect(intentStackLive({ registrationSIPAImplementation: "not-an-address" })).toBe(false)
  })

  it("arms on either per-intent implementation field", () => {
    expect(intentStackLive({ registrationSIPAImplementation: IMPL })).toBe(true)
    expect(intentStackLive({ depositSIPAImplementation: IMPL })).toBe(true)
  })
})

describe("cutoverActionFor", () => {
  const live = { registrationSIPAImplementation: IMPL }

  it("does nothing while the intent stack is not deployed", () => {
    expect(cutoverActionFor(record(), {})).toBeNull()
  })

  it("re-derives a clean legacy record once the stack is live", () => {
    expect(cutoverActionFor(record(), live)).toBe("rederive")
  })

  it("never re-derives a record money touched, a terminal one, or a current-scheme one", () => {
    expect(cutoverActionFor(record({ fundedAt: 5 }), live)).toBeNull()
    expect(cutoverActionFor(record({ phase: "confirmed" }), live)).toBeNull()
    expect(cutoverActionFor(record({ derivation: { scheme: INTENT_SCHEME } }), live)).toBeNull()
  })
})
