import { describe, expect, it } from "vitest"
import { potBalance, type PotBalanceInput } from "../../../src/core/services/pots"

const base: PotBalanceInput = {
  slots: [0n, 0n, 0n],
  held: 0n,
  ended: false,
  arrivals: [],
  byAddress: [0n, 0n, 0n],
  inFlight: [0n, 0n, 0n],
}

describe("potBalance", () => {
  it("counts a saving pot's arrivals for their members before any credit", () => {
    const balance = potBalance({
      ...base,
      slots: [10n, 0n, 0n],
      // 10 credited, 5 parked for member 1, 7 on its way to L2 for member 2.
      held: 15n,
      arrivals: [
        { memberIndex: 1, amount: 5n, parked: true },
        { memberIndex: 2, amount: 7n, parked: false },
      ],
    })
    expect(balance.perMember).toEqual([10n, 5n, 7n])
    expect(balance.uncounted).toEqual([0n, 5n, 7n])
    expect(balance.total).toBe(22n)
    expect(balance.spendable).toBe(15n)
    expect(balance.unattributed).toBe(0n)
    expect(balance.late).toBe(0n)
  })

  it("counts an arrival once after a run credits it, before the next scan drops it", () => {
    // Member 0 added 20, parked; a run credited it and paid 5 out, so the slot holds 15 and so does
    // the pot. The scan from before the run still lists the 20 as uncredited.
    const balance = potBalance({
      ...base,
      slots: [15n, 0n, 0n],
      held: 15n,
      arrivals: [
        { memberIndex: 0, amount: 20n, parked: true },
        { memberIndex: 1, amount: 3n, parked: false },
      ],
      credited: [{ memberIndex: 0, amount: 20n }],
    })
    expect(balance.perMember).toEqual([15n, 3n, 0n])
    expect(balance.total).toBe(18n)
  })

  it("still counts an arrival no credit names, whatever the pot's holdings read", () => {
    // The holdings read predates the park: the arrival is uncredited all the same.
    const balance = potBalance({
      ...base,
      held: 0n,
      arrivals: [{ memberIndex: 0, amount: 20n, parked: true }],
      credited: [{ memberIndex: 0, amount: 7n }],
    })
    expect(balance.perMember).toEqual([20n, 0n, 0n])
  })

  it("counts a DAI pot's L1 adds, claimed and still in flight", () => {
    const balance = potBalance({
      ...base,
      slots: [20n, 0n, 0n],
      held: 28n,
      byAddress: [0n, 8n, 0n],
      inFlight: [0n, 0n, 4n],
    })
    expect(balance.perMember).toEqual([20n, 8n, 4n])
    expect(balance.uncounted).toEqual([0n, 8n, 4n])
    expect(balance.total).toBe(32n)
    expect(balance.spendable).toBe(28n)
    expect(balance.unattributed).toBe(0n)
  })

  it("names an add that came in after the pot ended", () => {
    const balance = potBalance({
      ...base,
      ended: true,
      held: 6n,
      arrivals: [{ memberIndex: 0, amount: 6n, parked: true }],
    })
    expect(balance.perMember).toEqual([6n, 0n, 0n])
    expect(balance.late).toBe(6n)
  })

  it("keeps a plain transfer to the pot apart from every member", () => {
    const balance = potBalance({ ...base, slots: [3n, 0n, 0n], held: 10n })
    expect(balance.perMember).toEqual([3n, 0n, 0n])
    expect(balance.unattributed).toBe(7n)
    expect(balance.total).toBe(10n)
  })
})
