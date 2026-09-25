/**
 * The allowance states a ClaimFPC read can prove. A stored zero is three different things: no
 * subscription, spent until a renewal time, or renewable by the next batch. Only the summary read
 * separates the last two; an older instance leaves them ambiguous and must not block.
 */
import { describe, expect, it } from "vitest"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import {
  allowanceBlocksSponsoredAction,
  allowanceCovers,
  allowanceRenewalWaitSeconds,
  deriveAllowanceState,
} from "../../src/core/sponsorship"

const DAY = 86_400

const summary = (
  over: Partial<Extract<ClaimFpcAllowance, { source: "summary" }>>,
): ClaimFpcAllowance => ({
  source: "summary",
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: DAY,
  nextUses: 0,
  renewsAt: 1_000 + DAY,
  spendable: false,
  available: 0,
  anchor: { blockNumber: 9, timestamp: 50_000 },
  ...over,
})

const legacy = (
  over: Partial<Extract<ClaimFpcAllowance, { source: "legacy" }>>,
): ClaimFpcAllowance => ({
  source: "legacy",
  subscribed: true,
  uses: 0,
  maxTx: 100,
  refillPeriod: DAY,
  ...over,
})

describe("deriveAllowanceState", () => {
  it("tells no subscription apart from a spent one", () => {
    const state = deriveAllowanceState(summary({ subscribed: false, renewsAt: undefined }))
    expect(state).toEqual({ kind: "not-subscribed", maxTx: 100, renews: true })
    expect(allowanceBlocksSponsoredAction(state)).toBe(false)
  })

  it("counts remaining uses", () => {
    const state = deriveAllowanceState(
      summary({ uses: 7, nextUses: 7, spendable: true, available: 7 }),
    )
    expect(state).toEqual({ kind: "available", available: 7, renews: true })
  })

  it("holds a spent allowance until its renewal time", () => {
    const state = deriveAllowanceState(summary({}))
    expect(state).toEqual({ kind: "exhausted", renewsAt: 1_000 + DAY, anchorTimestamp: 50_000 })
    expect(allowanceBlocksSponsoredAction(state)).toBe(true)
  })

  it("does not block a stored zero the next batch renews", () => {
    const state = deriveAllowanceState(
      summary({
        anchor: { blockNumber: 12, timestamp: 1_000 + DAY },
        spendable: true,
        available: 100,
      }),
    )
    expect(state).toEqual({ kind: "renews-on-next-action", available: 100 })
    expect(allowanceBlocksSponsoredAction(state)).toBe(false)
  })

  it("never offers a renewal on a rail that does not renew", () => {
    const state = deriveAllowanceState(summary({ maxTx: 1, refillPeriod: 0, renewsAt: undefined }))
    expect(state).toEqual({ kind: "does-not-renew" })
    expect(allowanceBlocksSponsoredAction(state)).toBe(true)
  })

  it("leaves a stored zero on an older instance unknown, without blocking", () => {
    const state = deriveAllowanceState(legacy({}))
    expect(state).toEqual({ kind: "exhausted-renewal-unknown" })
    expect(allowanceBlocksSponsoredAction(state)).toBe(false)
  })

  it("still reads uses and a non-renewing rail on an older instance", () => {
    expect(deriveAllowanceState(legacy({ uses: 3 }))).toEqual({
      kind: "available",
      available: 3,
      renews: true,
    })
    expect(deriveAllowanceState(legacy({ maxTx: 1, refillPeriod: 0 }))).toEqual({
      kind: "does-not-renew",
    })
    expect(deriveAllowanceState(legacy({ subscribed: false }))).toMatchObject({
      kind: "not-subscribed",
    })
  })
})

describe("allowanceRenewalWaitSeconds", () => {
  const exhausted = { kind: "exhausted" as const, renewsAt: 10_000, anchorTimestamp: 6_400 }

  it("counts from the read's anchor, less the wall time since the read", () => {
    expect(allowanceRenewalWaitSeconds(exhausted, 0, 0)).toBe(3_600)
    expect(allowanceRenewalWaitSeconds(exhausted, 1_000, 601_000)).toBe(3_000)
  })

  it("stops at zero instead of claiming a renewal", () => {
    expect(allowanceRenewalWaitSeconds(exhausted, 0, 7_200_000)).toBe(0)
  })
})

describe("allowanceCovers", () => {
  it("counts a gift as a second use beside the batch that carries it", () => {
    expect(allowanceCovers({ kind: "available", available: 2, renews: true }, 2)).toBe(true)
    expect(allowanceCovers({ kind: "available", available: 1, renews: true }, 2)).toBe(false)
  })

  it("lets a stored zero the next batch renews carry a gift", () => {
    expect(allowanceCovers({ kind: "renews-on-next-action", available: 100 }, 2)).toBe(true)
  })

  it("opens a subscription's whole allowance, first use included", () => {
    expect(allowanceCovers({ kind: "not-subscribed", maxTx: 100, renews: true }, 2)).toBe(true)
    expect(allowanceCovers({ kind: "not-subscribed", maxTx: 1, renews: false }, 2)).toBe(false)
  })

  it("covers nothing it cannot confirm", () => {
    expect(allowanceCovers({ kind: "exhausted-renewal-unknown" }, 1)).toBe(false)
    expect(allowanceCovers({ kind: "exhausted", renewsAt: 2, anchorTimestamp: 1 }, 1)).toBe(false)
    expect(allowanceCovers({ kind: "does-not-renew" }, 1)).toBe(false)
  })
})
