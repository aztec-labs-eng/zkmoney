/** A shown address's capacity: its eligibility against the bucket it names, and why a fixed amount is held. */
import { describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import type { PortalCapacitySnapshot } from "@obsidion/sdk"
import {
  capacityHold,
  targetEligibility,
  type TargetCapacity,
} from "../../../src/engine/deposits/targetCapacity"
import type {
  CapacityEligibility,
  RequiredCredit,
} from "../../../src/oxide/portalCapacityEligibility"
import { createPortalCapacityStore } from "../../../src/oxide/portalCapacityStore"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const PORTAL = `0x${"a0".repeat(20)}`
const DAI = `0x${"da".repeat(20)}`
const CAP = 5166n * 10n ** 18n
const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

const KEY = { chainId: 31337, portal: PORTAL, token: DAI } as const
const known = (whole: bigint): RequiredCredit => ({
  status: "known",
  atomic: whole * 10n ** 18n,
  token: DAI,
  decimals: 18,
})
const snapshot = (availableAtomic: bigint): PortalCapacitySnapshot => ({
  ...KEY,
  decimals: 18,
  blockNumber: 1n,
  blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
  rateAtomicPerSecond: 10n ** 18n,
  globalLimitAtomic: 50_000n * 10n ** 18n,
  availableAtomic,
  txAmountCapAtomic: CAP,
})
const capacity = (patch: Partial<TargetCapacity>): TargetCapacity => ({
  resolution: "resolved",
  retry: () => {},
  ...patch,
})

describe("targetEligibility", () => {
  it("keeps the target's own reason while no bucket is named", () => {
    const unknown: CapacityEligibility = { kind: "checking" }
    expect(targetEligibility(capacity({ unknown }), known(1n), Date.now())).toBe(unknown)
  })

  it("is checking until the bucket has a state", () => {
    const store = createPortalCapacityStore(KEY, {
      read: async () => snapshot(0n),
      now: () => Date.now(),
      query: testQuery(),
    })
    expect(targetEligibility(capacity({}), known(1n), Date.now())).toEqual({ kind: "checking" })
    expect(targetEligibility(capacity({ store }), known(1n), Date.now())).toEqual({
      kind: "checking",
    })
  })

  it("evaluates the amount against the bucket's state", async () => {
    const store = createPortalCapacityStore(KEY, {
      read: async () => snapshot(500n * 10n ** 18n),
      now: () => Date.now(),
      query: testQuery(),
    })
    const target = capacity({ store, state: await store.refreshForSubmit() })

    expect(targetEligibility(target, known(10n), Date.now()).kind).toBe("fits")
    expect(targetEligibility(target, known(2_000n), Date.now()).kind).toBe("exceeds-available")
  })

  it("holds a deposit to a verified address by its ceiling alone, past the cap and an empty bucket", async () => {
    const store = createPortalCapacityStore(KEY, {
      read: async () => snapshot(0n),
      now: () => Date.now(),
      query: testQuery(),
    })
    const target = capacity({ store, state: await store.refreshForSubmit() })
    const ceiling = 20_000n * 10n ** 18n

    expect(targetEligibility(target, known(6_000n), Date.now(), ceiling).kind).toBe("authorized")
    expect(targetEligibility(capacity({}), known(6_000n), Date.now(), ceiling).kind).toBe(
      "authorized",
    )
    expect(targetEligibility(target, known(20_001n), Date.now(), ceiling).kind).toBe(
      "exceeds-operation-cap",
    )
  })
})

describe("capacityHold", () => {
  it("names a hold only for an amount known capacity refuses", () => {
    const hold = (kind: string) => capacityHold({ kind } as CapacityEligibility)
    expect(hold("exceeds-available")).toBe("capacity")
    expect(hold("exceeds-ceiling")).toBe("ceiling")
    expect(hold("exceeds-operation-cap")).toBe("protocol")
    expect(hold("fits")).toBeUndefined()
    expect(hold("checking")).toBeUndefined()
  })
})
