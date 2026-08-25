import { describe, expect, it } from "vitest"
import {
  groupNets,
  settleUp,
  type GroupExpense,
  type GroupSettledEdge,
  type MemberNet,
} from "../../../src/index.js"

function expense(overrides: Partial<GroupExpense> = {}): GroupExpense {
  return {
    id: "e1",
    groupId: "g1",
    payerTag: "alice",
    description: "dinner",
    amount: 6000n,
    between: ["alice", "bob", "carol"],
    splitKind: "equal",
    recordedAt: 1_700_000_000_000,
    recordedBy: "alice",
    signature: "0x" + "ab".repeat(64),
    ...overrides,
  }
}

const ROSTER = ["alice", "bob", "carol"]
const sumNets = (nets: MemberNet[]): bigint => nets.reduce((sum, m) => sum + m.net, 0n)
const netOf = (nets: MemberNet[], tag: string): bigint => nets.find((m) => m.tag === tag)!.net

describe("groupNets", () => {
  it("credits the payer and debits everyone the cost was shared between", () => {
    const nets = groupNets([expense()], ROSTER)
    expect(nets).toEqual([
      { tag: "alice", paid: 6000n, owed: 2000n, settled: 0n, net: 4000n },
      { tag: "bob", paid: 0n, owed: 2000n, settled: 0n, net: -2000n },
      { tag: "carol", paid: 0n, owed: 2000n, settled: 0n, net: -2000n },
    ])
  })

  it("returns members in roster order, not tag order", () => {
    const nets = groupNets([expense()], ["carol", "alice", "bob"])
    expect(nets.map((m) => m.tag)).toEqual(["carol", "alice", "bob"])
  })

  it("leaves a member with no expenses at zero", () => {
    const nets = groupNets([expense({ between: ["alice", "bob"], amount: 1000n })], ROSTER)
    expect(netOf(nets, "carol")).toBe(0n)
    expect(sumNets(nets)).toBe(0n)
  })

  it("sums to zero however the costs fall", () => {
    const expenses = [
      expense({ id: "e1", payerTag: "alice", amount: 100n }),
      expense({ id: "e2", payerTag: "bob", amount: 7n, between: ["bob", "carol"] }),
      expense({
        id: "e3",
        payerTag: "carol",
        amount: 999n,
        splitKind: "shares",
        weights: [1n, 3n, 5n],
      }),
      expense({
        id: "e4",
        payerTag: "bob",
        amount: 50n,
        splitKind: "exact",
        weights: [20n, 25n, 5n],
      }),
      expense({ id: "e5", payerTag: "alice", amount: 1n, between: ["carol"] }),
    ]
    const nets = groupNets(expenses, ROSTER)
    expect(sumNets(nets)).toBe(0n)
    expect(nets.every((m) => m.net === m.paid - m.owed + m.settled)).toBe(true)
  })

  it("stays at zero across a randomized sweep", () => {
    let seed = 42
    const next = (bound: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % bound
    }
    const roster = Array.from({ length: 7 }, (_, i) => `m${i}`)
    for (let round = 0; round < 200; round++) {
      const expenses = Array.from({ length: 1 + next(5) }, (_, i) => {
        const size = 1 + next(roster.length)
        return expense({
          id: `r${round}-e${i}`,
          payerTag: roster[next(roster.length)],
          amount: BigInt(1 + next(10_000)),
          between: roster.slice(0, size),
          splitKind: "equal",
        })
      })
      expect(sumNets(groupNets(expenses, roster))).toBe(0n)
    }
  })

  it("folds a settled transfer into the balance", () => {
    const settled: GroupSettledEdge[] = [
      {
        groupId: "g1",
        round: "0xr1",
        fromTag: "bob",
        toTag: "alice",
        amount: 2000n,
        txHash: "0x1",
      },
    ]
    const nets = groupNets([expense()], ROSTER, settled)
    expect(netOf(nets, "bob")).toBe(0n)
    expect(netOf(nets, "alice")).toBe(2000n)
    expect(sumNets(nets)).toBe(0n)
  })

  it("reads as all zeros once every edge of a round is paid", () => {
    const settled: GroupSettledEdge[] = [
      {
        groupId: "g1",
        round: "0xr1",
        fromTag: "bob",
        toTag: "alice",
        amount: 2000n,
        txHash: "0x1",
      },
      {
        groupId: "g1",
        round: "0xr1",
        fromTag: "carol",
        toTag: "alice",
        amount: 2000n,
        txHash: "0x2",
      },
    ]
    expect(groupNets([expense()], ROSTER, settled).every((m) => m.net === 0n)).toBe(true)
  })

  it("refuses an expense naming somebody outside the roster", () => {
    expect(() => groupNets([expense({ between: ["alice", "mallory"] })], ROSTER)).toThrow(
      /mallory, who is not in the roster/,
    )
    expect(() => groupNets([expense({ payerTag: "mallory" })], ROSTER)).toThrow(
      /mallory, who is not in the roster/,
    )
  })

  it("refuses a settled edge naming somebody outside the roster", () => {
    const settled: GroupSettledEdge[] = [
      {
        groupId: "g1",
        round: "0xr1",
        fromTag: "mallory",
        toTag: "alice",
        amount: 1n,
        txHash: "0x1",
      },
    ]
    expect(() => groupNets([], ROSTER, settled)).toThrow(/not in the roster/)
  })

  it("refuses an unsound expense rather than totalling something impossible", () => {
    expect(() => groupNets([expense({ amount: 0n })], ROSTER)).toThrow(/cannot total expense e1/)
  })

  it("counts a duplicated roster entry once", () => {
    const nets = groupNets([expense()], ["alice", "alice", "bob", "carol"])
    expect(nets).toHaveLength(3)
    expect(sumNets(nets)).toBe(0n)
  })
})

/** `settleUp` takes nets; these fixtures skip the expense layer. */
const nets = (entries: [string, bigint][]): MemberNet[] =>
  entries.map(([tag, net]) => ({ tag, paid: 0n, owed: 0n, settled: 0n, net }))

const debtTotal = (entries: MemberNet[]): bigint =>
  entries.reduce((sum, m) => (m.net < 0n ? sum - m.net : sum), 0n)

describe("settleUp", () => {
  it("clears a single debt with a single transfer", () => {
    expect(
      settleUp(
        nets([
          ["alice", 2000n],
          ["bob", -2000n],
        ]),
      ),
    ).toEqual([{ fromTag: "bob", toTag: "alice", amount: 2000n }])
  })

  it("returns nothing when everyone is already square", () => {
    expect(
      settleUp(
        nets([
          ["alice", 0n],
          ["bob", 0n],
        ]),
      ),
    ).toEqual([])
    expect(settleUp([])).toEqual([])
  })

  it("leaves a member at exactly zero out of the plan", () => {
    const plan = settleUp(
      nets([
        ["alice", 50n],
        ["bob", 0n],
        ["carol", -50n],
      ]),
    )
    expect(plan).toEqual([{ fromTag: "carol", toTag: "alice", amount: 50n }])
    expect(plan.some((edge) => edge.fromTag === "bob" || edge.toTag === "bob")).toBe(false)
  })

  it("nets mutual debts down to one transfer", () => {
    // Alice owes Bob 30 and Bob owes Alice 50: only the 20 difference moves.
    expect(
      settleUp(
        nets([
          ["alice", 20n],
          ["bob", -20n],
        ]),
      ),
    ).toEqual([{ fromTag: "bob", toTag: "alice", amount: 20n }])
  })

  it("splits one debtor across many creditors, largest creditor first", () => {
    const plan = settleUp(
      nets([
        ["alice", 50n],
        ["bob", 30n],
        ["carol", 20n],
        ["dave", -100n],
      ]),
    )
    expect(plan).toEqual([
      { fromTag: "dave", toTag: "alice", amount: 50n },
      { fromTag: "dave", toTag: "bob", amount: 30n },
      { fromTag: "dave", toTag: "carol", amount: 20n },
    ])
  })

  it("pays the largest creditor from the largest debtor at each step", () => {
    // Debts 10 and 9 against credits 12 and 7: the largest pair meet first.
    const plan = settleUp(
      nets([
        ["ann", 12n],
        ["ben", 7n],
        ["cat", -10n],
        ["dan", -9n],
      ]),
    )
    expect(plan).toEqual([
      { fromTag: "cat", toTag: "ann", amount: 10n },
      { fromTag: "dan", toTag: "ben", amount: 7n },
      { fromTag: "dan", toTag: "ann", amount: 2n },
    ])
  })

  it("breaks ties by tag order on both sides", () => {
    const plan = settleUp(
      nets([
        ["bob", 10n],
        ["alice", 10n],
        ["dave", -10n],
        ["carol", -10n],
      ]),
    )
    expect(plan).toEqual([
      { fromTag: "carol", toTag: "alice", amount: 10n },
      { fromTag: "dave", toTag: "bob", amount: 10n },
    ])
  })

  it("is deterministic however the nets are ordered", () => {
    const entries: [string, bigint][] = [
      ["ann", 37n],
      ["ben", -11n],
      ["cat", 4n],
      ["dan", -30n],
    ]
    const plan = settleUp(nets(entries))
    expect(settleUp(nets([...entries].reverse()))).toEqual(plan)
    expect(settleUp(nets([entries[2], entries[0], entries[3], entries[1]]))).toEqual(plan)
  })

  it("never asks anybody to pay themselves", () => {
    const plan = settleUp(
      nets([
        ["alice", 5n],
        ["bob", -3n],
        ["carol", -2n],
      ]),
    )
    expect(plan.every((edge) => edge.fromTag !== edge.toTag)).toBe(true)
  })

  it("moves exactly the total debt, in at most n-1 transfers", () => {
    const cases: [string, bigint][][] = [
      [
        ["a", 1n],
        ["b", -1n],
      ],
      [
        ["a", 100n],
        ["b", -30n],
        ["c", -70n],
      ],
      [
        ["a", 33n],
        ["b", 33n],
        ["c", 34n],
        ["d", -100n],
      ],
      [
        ["a", 7n],
        ["b", -3n],
        ["c", -3n],
        ["d", -1n],
      ],
      [
        ["a", 0n],
        ["b", 0n],
        ["c", 0n],
      ],
    ]
    for (const entries of cases) {
      const board = nets(entries)
      const plan = settleUp(board)
      expect(plan.reduce((sum, edge) => sum + edge.amount, 0n)).toBe(debtTotal(board))
      expect(plan.length).toBeLessThanOrEqual(Math.max(board.length - 1, 0))
      expect(plan.every((edge) => edge.amount > 0n)).toBe(true)
    }
  })

  it("clears a ten-member group in at most nine transfers", () => {
    const board = nets([
      ["m0", 1000n],
      ["m1", -101n],
      ["m2", 37n],
      ["m3", -450n],
      ["m4", 0n],
      ["m5", -12n],
      ["m6", 89n],
      ["m7", -700n],
      ["m8", 200n],
      ["m9", -63n],
    ])
    const plan = settleUp(board)
    expect(plan.length).toBeLessThanOrEqual(9)
    expect(plan.reduce((sum, edge) => sum + edge.amount, 0n)).toBe(debtTotal(board))
    // Applying the plan leaves everybody at zero.
    const after = new Map(board.map((m) => [m.tag, m.net]))
    for (const edge of plan) {
      after.set(edge.fromTag, after.get(edge.fromTag)! + edge.amount)
      after.set(edge.toTag, after.get(edge.toTag)! - edge.amount)
    }
    expect([...after.values()].every((net) => net === 0n)).toBe(true)
  })

  it("clears every board in a randomized sweep, and always settles it flat", () => {
    let seed = 7
    const next = (bound: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % bound
    }
    for (let round = 0; round < 300; round++) {
      const size = 2 + next(9)
      const entries: [string, bigint][] = Array.from({ length: size }, (_, i) => [
        `m${String(i).padStart(2, "0")}`,
        BigInt(next(2001) - 1000),
      ])
      // Force the board to balance: the last member absorbs the rest.
      const drift = entries.reduce((sum, [, net]) => sum + net, 0n)
      entries[size - 1][1] -= drift
      const board = nets(entries)

      const plan = settleUp(board)
      expect(plan.length).toBeLessThanOrEqual(size - 1)
      expect(plan.reduce((sum, edge) => sum + edge.amount, 0n)).toBe(debtTotal(board))

      const after = new Map(board.map((m) => [m.tag, m.net]))
      for (const edge of plan) {
        expect(edge.fromTag).not.toBe(edge.toTag)
        after.set(edge.fromTag, after.get(edge.fromTag)! + edge.amount)
        after.set(edge.toTag, after.get(edge.toTag)! - edge.amount)
      }
      expect([...after.values()].every((net) => net === 0n)).toBe(true)
    }
  })

  it("refuses a board that does not balance, rather than leaving a residue", () => {
    expect(() =>
      settleUp(
        nets([
          ["alice", 10n],
          ["bob", -9n],
        ]),
      ),
    ).toThrow(/sum to 1/)
  })

  it("settles the awkward penny case end to end", () => {
    // Alice fronts 100 for three; the 1-atom remainder makes her own share 34.
    const board = groupNets([expense({ amount: 100n })], ROSTER)
    expect(board.map((m) => m.net)).toEqual([66n, -33n, -33n])
    const plan = settleUp(board)
    expect(plan).toEqual([
      { fromTag: "bob", toTag: "alice", amount: 33n },
      { fromTag: "carol", toTag: "alice", amount: 33n },
    ])
  })
})
