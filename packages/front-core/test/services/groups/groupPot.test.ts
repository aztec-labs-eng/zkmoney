import { describe, expect, it } from "vitest"
import {
  buildSettlementPlan,
  groupNets,
  settleTabInPayout,
  verifyPotPayoutEdge,
  type GroupExpense,
} from "../../../src/index.js"

const GROUP = "g1"
const ROSTER = ["alice", "bob", "carol"]

const expense = (id: string, payerTag: string, amount: bigint): GroupExpense => ({
  id,
  groupId: GROUP,
  payerTag,
  description: "dinner",
  amount,
  between: ROSTER,
  splitKind: "equal",
  recordedAt: 1_700_000_000_000,
  recordedBy: payerTag,
  signature: "0xsig",
})

// alice paid 6000 for all three: alice +4000, bob -2000, carol -2000.
const expenses = [expense("e1", "alice", 6000n)]
const nets = groupNets(expenses, ROSTER, [])
const state = { groupId: GROUP, roster: ROSTER, expenses }

describe("settleTabInPayout", () => {
  it("pays the member owed more and the members who owe less, keeping the total", () => {
    const out = settleTabInPayout([1000n, 3000n, 3000n], ROSTER, nets)
    expect(out).toEqual({ ok: true, shares: [5000n, 1000n, 1000n] })
  })

  it("matches nets by tag, not by position", () => {
    const out = settleTabInPayout([3000n, 1000n, 3000n], ["bob", "alice", "carol"], nets)
    expect(out).toEqual({ ok: true, shares: [1000n, 5000n, 1000n] })
  })

  it("refuses when a member owes more than their share", () => {
    expect(settleTabInPayout([1000n, 1000n, 3000n], ROSTER, nets)).toEqual({
      ok: false,
      problem: "short",
      tag: "bob",
      share: 1000n,
      owes: 2000n,
    })
  })

  it("refuses when someone with a balance is not in the pot", () => {
    expect(settleTabInPayout([1000n, 1000n], ["alice", "bob"], nets)).toEqual({
      ok: false,
      problem: "outside",
      tag: "carol",
    })
  })
})

describe("verifyPotPayoutEdge", () => {
  const plan = buildSettlementPlan(state)
  const payout = { round: plan.round, memberTags: ROSTER, shares: [5000n, 1000n, 1000n] }
  const edge = { fromTag: "bob", toTag: "alice", amount: 2000n, round: plan.round }

  it("accepts an edge of the plan an approved payout settled", () => {
    expect(plan.edges).toContainEqual({ fromTag: "bob", toTag: "alice", amount: 2000n })
    expect(verifyPotPayoutEdge(edge, [payout], state)).toEqual({ ok: true })
  })

  it.each([
    ["no payout settles the round", { ...edge }, [], state],
    ["the payout names another round", edge, [{ ...payout, round: "0xother" }], state],
    ["the amount differs from the plan", { ...edge, amount: 2500n }, [payout], state],
    ["the edge is not in the plan", { ...edge, fromTag: "alice", toTag: "bob" }, [payout], state],
    [
      "the ledger has moved since the payout",
      edge,
      [payout],
      { ...state, expenses: [...expenses, expense("e2", "bob", 300n)] },
    ],
    [
      "the payout pays a member less than the tab owes them",
      edge,
      [{ ...payout, shares: [3000n, 2000n, 2000n] }],
      state,
    ],
    [
      "a member with a balance is not in the pot",
      edge,
      [{ ...payout, memberTags: ["alice", "bob"], shares: [5000n, 1000n] }],
      state,
    ],
  ])("refuses when %s", (_label, e, payouts, s) => {
    expect(verifyPotPayoutEdge(e, payouts, s).ok).toBe(false)
  })
})
