// @vitest-environment node
/** Which settle-up round a device acts on. A round is only ever shown once it still matches what
 *  this device's own ledger implies — a member cannot propose a settlement in their own favour, and
 *  a stale one is a refusal with a reason rather than a silent drop. */
import { describe, expect, it } from "vitest"
import { buildSettlementPlan, type GroupExpense } from "@obsidion/front-core"
import { liveRound, pendingRoundId } from "../../../src/features/group/groupActions"
import type { GroupRecord } from "../../../src/features/group/groupStore"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const GROUP_ID = "1700000000-ab12cd"
const ROSTER = ["me", "alice", "bob"]

const group: GroupRecord = {
  groupId: GROUP_ID,
  name: "Ski trip",
  members: ROSTER.map((tag) => ({ tag })),
  role: "joined",
  createdAt: 1,
}

const expense = (over: Partial<GroupExpense> = {}): GroupExpense => ({
  id: "e1",
  groupId: GROUP_ID,
  payerTag: "alice",
  description: "Dinner",
  amount: usd(60),
  between: ROSTER,
  splitKind: "equal",
  recordedAt: 1,
  recordedBy: "alice",
  signature: "0x",
  ...over,
})

const ledger = (over: Record<string, unknown> = {}) => ({
  expenses: [] as GroupExpense[],
  voided: [],
  voids: [],
  rounds: [] as never[],
  settled: [] as never[],
  malformed: 0,
  ...over,
})

/** The round the ledger itself implies, signed by whoever proposed it. */
const honestRound = (expenses: GroupExpense[], proposedBy: string) => {
  const plan = buildSettlementPlan({ groupId: GROUP_ID, roster: ROSTER, expenses })
  return {
    groupId: GROUP_ID,
    round: plan.round,
    edges: plan.edges,
    proposedBy,
    proposedAt: 2,
    signature: "0x",
  }
}

describe("liveRound", () => {
  it("is undefined while nothing has been proposed", () => {
    expect(liveRound(group, "me", ledger({ expenses: [expense()] }))).toBeUndefined()
  })

  it("shows the viewer's own side of a round that matches the ledger", () => {
    const expenses = [expense()]
    const round = honestRound(expenses, "alice")
    const result = liveRound(group, "me", ledger({ expenses, rounds: [round] }))!
    expect(result.refusal).toBeUndefined()
    expect(result.edges!.map((e) => `${e.direction} ${e.counterpartyTag} ${e.amount}`)).toEqual([
      `owe alice ${usd(20)}`,
    ])
  })

  it("refuses a round whose edges are not what this ledger implies", () => {
    const expenses = [expense()]
    const honest = honestRound(expenses, "alice")
    // Alice asks for more than the ledger says she is owed.
    const round = {
      ...honest,
      edges: honest.edges.map((edge) => ({ ...edge, amount: edge.amount * 2n })),
    }
    const result = liveRound(group, "me", ledger({ expenses, rounds: [round] }))!
    expect(result.edges).toBeUndefined()
    expect(result.refusal).toContain("do not match")
  })

  it("refuses a round that demands nothing rather than quietly dropping it", () => {
    const expenses = [expense()]
    const round = { ...honestRound(expenses, "alice"), edges: [] }
    expect(liveRound(group, "me", ledger({ expenses, rounds: [round] }))!.refusal).toBeTruthy()
  })

  it("refuses a round proposed against a ledger this device has moved on from", () => {
    const round = honestRound([expense()], "alice")
    // A second cost landed after the round went out, so it no longer settles the board.
    const expenses = [expense(), expense({ id: "e2", payerTag: "bob", amount: usd(30) })]
    const result = liveRound(group, "me", ledger({ expenses, rounds: [round] }))!
    expect(result.refusal).toContain("different ledger")
  })

  it("stops showing a round once every edge of it is paid", () => {
    const expenses = [expense()]
    const round = honestRound(expenses, "alice")
    const settled = round.edges.map((edge) => ({
      groupId: GROUP_ID,
      round: round.round,
      fromTag: edge.fromTag,
      toTag: edge.toTag,
      amount: edge.amount,
      txHash: "0xtx",
    }))
    expect(liveRound(group, "me", ledger({ expenses, rounds: [round], settled }))).toBeUndefined()
  })

  it("marks a half-paid round's paid edge without refusing the rest", () => {
    // One member fronted for three, so the plan is two transfers into the same payee.
    const expenses = [expense()]
    const round = honestRound(expenses, "alice")
    expect(round.edges.length).toBeGreaterThan(1)
    const [first] = round.edges
    const settled = [
      {
        groupId: GROUP_ID,
        round: round.round,
        fromTag: first!.fromTag,
        toTag: first!.toTag,
        amount: first!.amount,
        txHash: "0xtx",
      },
    ]
    // Paying the first transfer must not turn the second into a refusal.
    const result = liveRound(group, "alice", ledger({ expenses, rounds: [round], settled }))!
    expect(result.refusal).toBeUndefined()
    expect(result.edges!.map((e) => e.paid)).toContain(true)
    expect(result.edges!.map((e) => e.paid)).toContain(false)
  })
})

describe("pendingRoundId", () => {
  it("names the ledger being settled, and renames it when a cost lands", () => {
    const one = pendingRoundId(group, ledger({ expenses: [expense()] }))
    const two = pendingRoundId(group, ledger({ expenses: [expense(), expense({ id: "e2" })] }))
    expect(one).not.toBe(two)
    expect(pendingRoundId(group, ledger({ expenses: [expense()] }))).toBe(one)
  })
})
