/** When any member's wallet pushes a pot's slots on its own: payouts left after it ended, or open
 *  slots past the refund date of a pot that raised less than its goal. */
import { describe, expect, it } from "vitest"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { potHasCreditsToPush, potRaised } from "../src/features/paylink/splitLink"

const SHARE = 10n ** 18n
const status = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus =>
  ({
    ended: null,
    expiresAt: 1000n,
    slots: [40n, 0n],
    held: 40n,
    contributions: [{ memberIndex: 0, amount: 100n }],
    pendingPayouts: [],
    ...over,
  } as SplitLinkStatus)

describe("potHasCreditsToPush", () => {
  it("pushes what an ended pot still owes, and nothing once it owes nothing", () => {
    const closed = status({ ended: "closed", pendingPayouts: [{ memberIndex: 0, amount: 5n }] })
    expect(potHasCreditsToPush(closed, 0n)).toBe(true)
    expect(potHasCreditsToPush({ ...closed, pendingPayouts: [] }, 0n)).toBe(false)
  })

  it("pushes open slots only past the refund date, and never without one", () => {
    expect(potHasCreditsToPush(status(), 1000n)).toBe(false)
    expect(potHasCreditsToPush(status(), 1001n)).toBe(true)
    expect(potHasCreditsToPush(status({ expiresAt: 0n }), 5000n)).toBe(false)
    expect(potHasCreditsToPush(status({ slots: [0n, 0n] }), 1001n)).toBe(false)
  })

  it("never refunds a goal that was reached, even after spending", () => {
    // 100 raised, 60 spent: the pot holds 40 of a 100 goal, but the goal was met.
    expect(potHasCreditsToPush(status(), 1001n, { goal: 100n, raised: 100n })).toBe(false)
    expect(potHasCreditsToPush(status(), 1001n, { goal: 150n, raised: 100n })).toBe(true)
    expect(potHasCreditsToPush(status(), 1001n, { goal: 100n, raised: undefined })).toBe(false)
  })
})

describe("potRaised", () => {
  it("counts a DAI pot's contributions and deposits by address, at least what it holds", () => {
    expect(potRaised(status(), { saves: false })).toBe(100n)
    expect(potRaised(status(), { saves: false, byAddress: 30n })).toBe(130n)
    expect(potRaised(status({ held: 500n }), { saves: false })).toBe(500n)
  })

  it("values a pot that saves at the share price, and is unknown without one", () => {
    const saving = status({ contributions: [{ memberIndex: 0, amount: 80n * SHARE }] })
    expect(potRaised(saving, { saves: true, sharePrice: (125n * SHARE) / 100n })).toBe(100n * SHARE)
    expect(potRaised(saving, { saves: true })).toBeUndefined()
  })
})
