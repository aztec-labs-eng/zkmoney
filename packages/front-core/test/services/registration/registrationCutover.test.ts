import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import {
  LEGACY_REGISTRATION_SCHEME,
  classifyRegistrationCutover,
  recordDerivationScheme,
  type PendingRegistrationRecord,
} from "../../../src/core/services/registration"

const V2 = "sipa-intents-v2"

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

describe("recordDerivationScheme", () => {
  it("reads an unstamped record as the legacy scheme", () => {
    expect(recordDerivationScheme(record())).toBe(LEGACY_REGISTRATION_SCHEME)
    expect(recordDerivationScheme(record({ derivation: { scheme: V2 } }))).toBe(V2)
  })
})

describe("classifyRegistrationCutover", () => {
  const classify = (records: PendingRegistrationRecord[], fundsSeen?: () => boolean) =>
    classifyRegistrationCutover(records, { currentScheme: V2, fundsSeen })

  it("leaves terminal and current-scheme records untouched", () => {
    const terminal = record({ phase: "confirmed", fundedAt: 5 })
    const current = record({ derivation: { scheme: V2 } })
    const plan = classify([terminal, current])
    expect(plan.untouched).toEqual([terminal, current])
    expect(plan.drain).toEqual([])
    expect(plan.rederive).toEqual([])
  })

  it("drains a stale record the moment money touched its address", () => {
    const funded = record({ fundedAt: 5 })
    const swept = record({ sweptAt: 6 })
    const selfFunded = record({ fundingTxHash: `0x${"e6".repeat(32)}` as Hex })
    const plan = classify([funded, swept, selfFunded])
    expect(plan.drain).toEqual([funded, swept, selfFunded])
  })

  it("drains on a live balance the record has not stamped yet", () => {
    const clean = record()
    const plan = classify([clean], () => true)
    expect(plan.drain).toEqual([clean])
  })

  it("re-derives a clean stale record", () => {
    const clean = record()
    const unbroadcast = record({ broadcast: false })
    const plan = classify([clean, unbroadcast])
    expect(plan.rederive).toEqual([clean, unbroadcast])
  })
})
