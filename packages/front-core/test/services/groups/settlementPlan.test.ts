import { describe, expect, it } from "vitest"
import {
  buildSettlementPlan,
  groupNets,
  memberSettlementEdges,
  resolveSettledEdgeRound,
  settledEdgeKey,
  settlementRoundId,
  settlementRoundView,
  verifySettlementPlan,
  type GroupExpense,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type SettlementLedgerState,
} from "../../../src/index.js"

const ROSTER = ["alice", "bob", "carol"]

function expense(overrides: Partial<GroupExpense> = {}): GroupExpense {
  return {
    id: "e1",
    groupId: "g1",
    payerTag: "alice",
    description: "dinner",
    amount: 6000n,
    between: ROSTER,
    splitKind: "equal",
    recordedAt: 1_700_000_000_000,
    recordedBy: "alice",
    signature: "0x" + "ab".repeat(64),
    ...overrides,
  }
}

const state = (overrides: Partial<SettlementLedgerState> = {}): SettlementLedgerState => ({
  groupId: "g1",
  roster: ROSTER,
  expenses: [expense()],
  ...overrides,
})

/** A signed round is a plan plus its author; the signature is checked at ingestion, not here. */
const round = (
  plan: ReturnType<typeof buildSettlementPlan>,
  proposedBy = "alice",
): GroupSettlementRound => ({
  groupId: plan.groupId,
  round: plan.round,
  edges: plan.edges,
  proposedBy,
  proposedAt: 1_700_000_100_000,
  signature: "0x" + "cd".repeat(64),
})

describe("settlementRoundId", () => {
  it("is the same on two devices holding the same ledger", () => {
    expect(settlementRoundId(state())).toBe(settlementRoundId(state()))
  })

  it("ignores the order the roster and the expenses arrive in", () => {
    const a = state({
      roster: ["alice", "bob", "carol"],
      expenses: [expense({ id: "e1" }), expense({ id: "e2" })],
    })
    const b = state({
      roster: ["carol", "alice", "bob"],
      expenses: [expense({ id: "e2" }), expense({ id: "e1" })],
    })
    expect(settlementRoundId(b)).toBe(settlementRoundId(a))
  })

  it("changes when a new expense lands", () => {
    const before = settlementRoundId(state())
    const after = settlementRoundId(state({ expenses: [expense(), expense({ id: "e2" })] }))
    expect(after).not.toBe(before)
  })

  it("changes when the roster changes", () => {
    expect(settlementRoundId(state({ roster: [...ROSTER, "dave"] }))).not.toBe(
      settlementRoundId(state()),
    )
  })

  it("changes once a round has been paid, so the next round is never deduped against it", () => {
    const first = buildSettlementPlan(state())
    const settled: GroupSettledEdge[] = first.edges.map((edge, i) => ({
      groupId: "g1",
      round: first.round,
      ...edge,
      txHash: `0x${i}`,
    }))
    expect(settlementRoundId(state({ settled }))).not.toBe(first.round)
  })

  it("belongs to its group", () => {
    expect(settlementRoundId(state({ groupId: "g2" }))).not.toBe(settlementRoundId(state()))
  })
})

describe("buildSettlementPlan", () => {
  it("carries the nets and the transfers that clear them", () => {
    const plan = buildSettlementPlan(state())
    expect(plan.nets.map((m) => m.net)).toEqual([4000n, -2000n, -2000n])
    expect(plan.edges).toEqual([
      { fromTag: "bob", toTag: "alice", amount: 2000n },
      { fromTag: "carol", toTag: "alice", amount: 2000n },
    ])
  })

  it("proposes nothing when the group is already square", () => {
    expect(buildSettlementPlan(state({ expenses: [] })).edges).toEqual([])
  })
})

describe("verifySettlementPlan", () => {
  it("accepts the plan this ledger implies", () => {
    const ledger = state()
    expect(verifySettlementPlan(round(buildSettlementPlan(ledger)), ledger)).toEqual({ ok: true })
  })

  it("refuses an edge whose amount was tampered with", () => {
    const ledger = state()
    const proposed = round(buildSettlementPlan(ledger))
    const tampered = {
      ...proposed,
      edges: [{ ...proposed.edges[0], amount: 1n }, proposed.edges[1]],
    }
    expect(verifySettlementPlan(tampered, ledger)).toEqual({
      ok: false,
      reason: "settlement edges do not match the ledger",
    })
  })

  it("refuses a plan that pays the proposer somebody else's money", () => {
    const ledger = state()
    const proposed = round(buildSettlementPlan(ledger))
    const rerouted = {
      ...proposed,
      edges: proposed.edges.map((edge) => ({ ...edge, toTag: "bob" })),
    }
    expect(verifySettlementPlan(rerouted, ledger).ok).toBe(false)
  })

  it("refuses an extra edge bolted onto a sound plan", () => {
    const ledger = state()
    const proposed = round(buildSettlementPlan(ledger))
    const padded = {
      ...proposed,
      edges: [...proposed.edges, { fromTag: "bob", toTag: "carol", amount: 5n }],
    }
    expect(verifySettlementPlan(padded, ledger).ok).toBe(false)
  })

  it("refuses a reordered edge list, since the order is what was signed", () => {
    const ledger = state()
    const proposed = round(buildSettlementPlan(ledger))
    const flipped = { ...proposed, edges: [...proposed.edges].reverse() }
    expect(verifySettlementPlan(flipped, ledger).ok).toBe(false)
  })

  it("refuses a round proposed against a ledger this device does not share", () => {
    const theirs = state({ expenses: [expense(), expense({ id: "e2", amount: 30n })] })
    const mine = state()
    expect(verifySettlementPlan(round(buildSettlementPlan(theirs)), mine)).toEqual({
      ok: false,
      reason: "round was proposed against a different ledger",
    })
  })

  it("refuses a round addressed to another group", () => {
    const ledger = state()
    const proposed = { ...round(buildSettlementPlan(ledger)), groupId: "g2" }
    expect(verifySettlementPlan(proposed, ledger)).toEqual({
      ok: false,
      reason: "round is for another group",
    })
  })

  it("reports rather than throws when the ledger will not total", () => {
    const ledger = state({ roster: ["alice", "bob"] })
    const verdict = verifySettlementPlan(round({ ...buildSettlementPlan(state()) }), ledger)
    expect(verdict.ok).toBe(false)
    expect(verdict).toMatchObject({ reason: expect.stringContaining("ledger does not total") })
  })

  it("does not care how a tag is spelled", () => {
    const ledger = state()
    const proposed = round(buildSettlementPlan(ledger))
    const shouted = {
      ...proposed,
      edges: proposed.edges.map((edge) => ({ ...edge, fromTag: edge.fromTag.toUpperCase() })),
    }
    expect(verifySettlementPlan(shouted, ledger)).toEqual({ ok: true })
  })
})

describe("a round as each member sees it", () => {
  const ledger = state()
  const plan = buildSettlementPlan(ledger)
  const proposed = round(plan)

  it("shows the debtor what they owe and to whom", () => {
    expect(memberSettlementEdges(proposed, "bob")).toEqual([
      {
        round: plan.round,
        fromTag: "bob",
        toTag: "alice",
        amount: 2000n,
        paid: false,
        direction: "owe",
        counterpartyTag: "alice",
      },
    ])
  })

  it("shows the creditor both incoming legs", () => {
    const mine = memberSettlementEdges(proposed, "alice")
    expect(mine).toHaveLength(2)
    expect(mine.every((edge) => edge.direction === "owed")).toBe(true)
    expect(mine.map((edge) => edge.counterpartyTag)).toEqual(["bob", "carol"])
  })

  it("leaves a member outside the plan with nothing to do", () => {
    expect(memberSettlementEdges(proposed, "dave")).toEqual([])
  })

  it("marks an edge paid once its transfer lands", () => {
    const settled: GroupSettledEdge[] = [
      {
        groupId: "g1",
        round: plan.round,
        fromTag: "bob",
        toTag: "alice",
        amount: 2000n,
        txHash: "0xaa",
      },
    ]
    const view = settlementRoundView(proposed, settled)
    expect(view.edges[0]).toMatchObject({ paid: true, txHash: "0xaa" })
    expect(view.edges[1].paid).toBe(false)
    expect(view.complete).toBe(false)
    expect(memberSettlementEdges(proposed, "bob", settled)[0].paid).toBe(true)
  })

  it("is complete once every edge is paid", () => {
    const settled: GroupSettledEdge[] = plan.edges.map((edge, i) => ({
      groupId: "g1",
      round: plan.round,
      ...edge,
      txHash: `0x${i}`,
    }))
    expect(settlementRoundView(proposed, settled).complete).toBe(true)
  })

  it("does not mark an edge paid from another round", () => {
    const settled: GroupSettledEdge[] = [
      {
        groupId: "g1",
        round: "0xdeadbeef",
        fromTag: "bob",
        toTag: "alice",
        amount: 2000n,
        txHash: "0xaa",
      },
    ]
    expect(settlementRoundView(proposed, settled).edges.every((edge) => !edge.paid)).toBe(true)
  })
})

describe("resolveSettledEdgeRound", () => {
  const plan = buildSettlementPlan(state())
  const proposed = round(plan)

  it("finds the round that calls for this transfer", () => {
    expect(
      resolveSettledEdgeRound({ fromTag: "bob", toTag: "alice", amount: 2000n }, [proposed]),
    ).toBe(plan.round)
  })

  it("refuses a transfer no round calls for", () => {
    expect(
      resolveSettledEdgeRound({ fromTag: "bob", toTag: "alice", amount: 999n }, [proposed]),
    ).toBeNull()
    expect(
      resolveSettledEdgeRound({ fromTag: "bob", toTag: "carol", amount: 2000n }, [proposed]),
    ).toBeNull()
    expect(
      resolveSettledEdgeRound({ fromTag: "bob", toTag: "alice", amount: 2000n }, []),
    ).toBeNull()
  })

  it("refuses an edge that names a round which does not call for it", () => {
    expect(
      resolveSettledEdgeRound({ fromTag: "bob", toTag: "alice", amount: 2000n, round: "0xnope" }, [
        proposed,
      ]),
    ).toBeNull()
  })

  it("keys an edge by its round and direction", () => {
    expect(settledEdgeKey({ round: "0xr1", fromTag: "Bob", toTag: "@Alice" })).toBe(
      "0xr1:bob>alice",
    )
  })
})

describe("the full cycle: spend, settle, spend again", () => {
  it("returns everyone to zero and starts a fresh balance", () => {
    // Round one: Alice fronts 6000 for three.
    const first = state({ expenses: [expense({ id: "e1", amount: 6000n })] })
    const planOne = buildSettlementPlan(first)
    expect(planOne.edges).toEqual([
      { fromTag: "bob", toTag: "alice", amount: 2000n },
      { fromTag: "carol", toTag: "alice", amount: 2000n },
    ])

    // Everyone pays. Nothing is deleted; the paid edges are recorded alongside the expenses.
    const settledOne: GroupSettledEdge[] = planOne.edges.map((edge, i) => ({
      groupId: "g1",
      round: planOne.round,
      ...edge,
      txHash: `0xr1-${i}`,
    }))
    const afterOne = state({ expenses: first.expenses, settled: settledOne })
    expect(groupNets(afterOne.expenses, ROSTER, settledOne).every((m) => m.net === 0n)).toBe(true)
    expect(buildSettlementPlan(afterOne).edges).toEqual([])
    expect(afterOne.expenses).toHaveLength(1)

    // Round two: Bob fronts 90 for three. The old expense is still on the books.
    const second = state({
      expenses: [...first.expenses, expense({ id: "e2", payerTag: "bob", amount: 90n })],
      settled: settledOne,
    })
    const planTwo = buildSettlementPlan(second)
    expect(planTwo.round).not.toBe(planOne.round)
    expect(planTwo.edges).toEqual([
      { fromTag: "alice", toTag: "bob", amount: 30n },
      { fromTag: "carol", toTag: "bob", amount: 30n },
    ])

    // The second round's transfers land on top of the first round's.
    const settledTwo: GroupSettledEdge[] = [
      ...settledOne,
      ...planTwo.edges.map((edge, i) => ({
        groupId: "g1",
        round: planTwo.round,
        ...edge,
        txHash: `0xr2-${i}`,
      })),
    ]
    const afterTwo = state({ expenses: second.expenses, settled: settledTwo })
    expect(groupNets(afterTwo.expenses, ROSTER, settledTwo).every((m) => m.net === 0n)).toBe(true)
    expect(buildSettlementPlan(afterTwo).edges).toEqual([])
    expect(afterTwo.expenses).toHaveLength(2)
  })

  it("keeps a partly-paid round honest: what is left still needs paying", () => {
    const ledger = state()
    const plan = buildSettlementPlan(ledger)
    const halfPaid: GroupSettledEdge[] = [
      { groupId: "g1", round: plan.round, ...plan.edges[0], txHash: "0xaa" },
    ]
    const nets = groupNets(ledger.expenses, ROSTER, halfPaid)
    expect(nets.map((m) => m.net)).toEqual([2000n, 0n, -2000n])
    expect(nets.reduce((sum, m) => sum + m.net, 0n)).toBe(0n)
  })
})
