/**
 * The allowance states a ClaimFPC read shows, in AZTEC. An empty allowance on a rail that renews
 * waits for its refill, so it never blocks. Only an empty one on a rail that never renews is
 * exhausted for good.
 */
import { describe, expect, it } from "vitest"
import {
  BATCH_FEE_ROOM,
  MAX_SPONSORED_CALLS,
  type ClaimFpcAllowance,
  type SponsoredRelays,
} from "@obsidion/sdk"
import {
  allowanceBlocksSponsoredAction,
  allowanceCovers,
  assertAllowancePays,
  coveredRelays,
  deriveAllowanceState,
  type SponsoredAllowanceState,
} from "../../src/core/sponsorship"

const DAY = 86_400
const AZTEC = 10n ** 18n
const DAILY = 500n * AZTEC

const allowance = (over: Partial<ClaimFpcAllowance>): ClaimFpcAllowance => ({
  subscribed: true,
  spendable: 0n,
  allowance: DAILY,
  refillPeriod: DAY,
  ...over,
})

describe("deriveAllowanceState", () => {
  it("tells no subscription apart from an empty allowance", () => {
    const state = deriveAllowanceState(allowance({ subscribed: false }))
    expect(state).toEqual({ kind: "not-subscribed", allowance: DAILY, renews: true })
    expect(allowanceBlocksSponsoredAction(state)).toBe(false)
  })

  it("shows what a batch can cost now beside the rail's allowance", () => {
    expect(deriveAllowanceState(allowance({ spendable: 7n * AZTEC }))).toEqual({
      kind: "available",
      available: 7n * AZTEC,
      allowance: DAILY,
      renews: true,
    })
    const voucher = allowance({ spendable: 20n * AZTEC, allowance: 20n * AZTEC, refillPeriod: 0 })
    expect(deriveAllowanceState(voucher)).toEqual({
      kind: "available",
      available: 20n * AZTEC,
      allowance: 20n * AZTEC,
      renews: false,
    })
  })

  it("keeps an empty allowance on a renewing rail available, without blocking", () => {
    const state = deriveAllowanceState(allowance({}))
    expect(state).toEqual({ kind: "available", available: 0n, allowance: DAILY, renews: true })
    expect(allowanceBlocksSponsoredAction(state)).toBe(false)
  })

  it("treats an empty allowance on a rail that never renews as exhausted", () => {
    const state = deriveAllowanceState(allowance({ refillPeriod: 0 }))
    expect(state).toEqual({ kind: "does-not-renew" })
    expect(allowanceBlocksSponsoredAction(state)).toBe(true)
  })
})

describe("allowanceCovers", () => {
  const held = (available: bigint): SponsoredAllowanceState => ({
    kind: "available",
    available,
    allowance: DAILY,
    renews: true,
  })
  const unopened: SponsoredAllowanceState = {
    kind: "not-subscribed",
    allowance: DAILY,
    renews: true,
  }

  it.each<[string, SponsoredAllowanceState, bigint, boolean]>([
    ["a cost up to what is available", held(3n * AZTEC), 3n * AZTEC, true],
    ["no cost above what is available", held(3n * AZTEC), 3n * AZTEC + 1n, false],
    ["nothing while an empty allowance waits for its refill", held(0n), 1n, false],
    ["a cost up to the whole allowance a subscribe opens", unopened, DAILY, true],
    ["no cost above the allowance a subscribe opens", unopened, DAILY + 1n, false],
    ["nothing on an allowance that never renews", { kind: "does-not-renew" }, 1n, false],
  ])("covers %s", (_, state, cost, covered) => {
    expect(allowanceCovers(state, cost)).toBe(covered)
  })
})

describe("coveredRelays", () => {
  const left = (available: bigint): SponsoredAllowanceState => ({
    kind: "available",
    available: BATCH_FEE_ROOM + available,
    allowance: DAILY,
    renews: true,
  })
  /** The requests that cost `costs`, in order. */
  const priced = (...costs: bigint[]) =>
    ({
      calls: costs.map((_, i) => ({ name: `relay ${i}` })),
      charge: costs.reduce((sum, cost) => sum + cost, 0n),
      requests: costs.map((maxCost, i) => ({ requestId: `0x${i}`, deadline: 1n, maxCost })),
    } as unknown as SponsoredRelays)

  it.each<[string, SponsoredAllowanceState, bigint[], number[]]>([
    ["every request that fits together", left(6n), [1n, 2n, 3n], [0, 1, 2]],
    ["no request past what is left, but a cheaper one after it", left(4n), [3n, 2n, 1n], [0, 2]],
    ["none where the batch's own fee leaves no room", left(0n), [1n], []],
    ["none on an allowance that never renews", { kind: "does-not-renew" }, [1n], []],
    [
      "at most the calls a batch takes",
      left(100n),
      Array.from({ length: MAX_SPONSORED_CALLS + 1 }, () => 1n),
      Array.from({ length: MAX_SPONSORED_CALLS }, (_, i) => i),
    ],
  ])("keeps %s", (_, allowance, costs, kept) => {
    const requested = priced(...costs)
    expect(coveredRelays(allowance, requested)).toEqual({
      kept,
      charge: kept.reduce((sum, i) => sum + costs[i]!, 0n),
      calls: kept.map((i) => requested.calls[i]),
      requests: kept.map((i) => requested.requests[i]),
    })
  })
})

describe("assertAllowancePays", () => {
  const left = (available: bigint): SponsoredAllowanceState => ({
    kind: "available",
    available,
    allowance: 100n,
    renews: true,
  })
  const unsubscribed: SponsoredAllowanceState = {
    kind: "not-subscribed",
    allowance: 100n,
    renews: true,
  }

  it.each([
    { name: "what is left", allowance: left(40n), charge: 40n },
    { name: "the allowance a subscribe opens", allowance: unsubscribed, charge: 100n },
  ])("passes a charge that $name covers", ({ allowance, charge }) => {
    expect(() => assertAllowancePays(allowance, charge)).not.toThrow()
  })

  it.each([
    {
      name: "above what is left",
      allowance: left(40n),
      charge: 41n,
      code: "sponsorship.allowanceExhausted",
    },
    {
      name: "on a spent rail that never renews",
      allowance: { kind: "does-not-renew" } as const,
      charge: 1n,
      code: "sponsorship.allowanceExhausted",
    },
    {
      name: "above a full allowance",
      allowance: left(100n),
      charge: 101n,
      code: "sponsorship.feesTooHigh",
    },
    {
      name: "above the rail's whole allowance while less is left",
      allowance: left(40n),
      charge: 101n,
      code: "sponsorship.feesTooHigh",
    },
    {
      name: "above the allowance a subscribe opens",
      allowance: unsubscribed,
      charge: 101n,
      code: "sponsorship.feesTooHigh",
    },
  ])("refuses a charge $name with $code", ({ allowance, charge, code }) => {
    expect(() => assertAllowancePays(allowance, charge)).toThrow(expect.objectContaining({ code }))
  })
})
