import { describe, expect, it } from "vitest"
import {
  expenseProblem,
  expenseShares,
  sanitizeExpenseDescription,
  type GroupExpense,
  type GroupSplitKind,
} from "../../../src/index.js"

/** An expense with the fields the arithmetic cares about; signing is covered elsewhere. */
function expense(overrides: Partial<GroupExpense> = {}): GroupExpense {
  return {
    id: "e1",
    groupId: "g1",
    payerTag: "alice",
    description: "dinner",
    amount: 6000n,
    between: ["alice", "bob", "carol"],
    splitKind: "equal" as GroupSplitKind,
    recordedAt: 1_700_000_000_000,
    recordedBy: "alice",
    signature: "0x" + "ab".repeat(64),
    ...overrides,
  }
}

const total = (shares: Map<string, bigint>): bigint =>
  [...shares.values()].reduce((sum, share) => sum + share, 0n)

describe("expenseShares — equal splits", () => {
  it("divides evenly when the amount divides", () => {
    expect([...expenseShares(expense({ amount: 6000n }))]).toEqual([
      ["alice", 2000n],
      ["bob", 2000n],
      ["carol", 2000n],
    ])
  })

  it("hands the remainder out one atom at a time, in tag order", () => {
    // 100 / 3 = 33 each, 1 left over. Every share ties, so tag order decides: alice.
    const shares = expenseShares(expense({ amount: 100n }))
    expect([...shares]).toEqual([
      ["alice", 34n],
      ["bob", 33n],
      ["carol", 33n],
    ])
    expect(total(shares)).toBe(100n)
  })

  it("gives at most one extra atom per member", () => {
    // 3 members, 2 left over: the two lowest tags.
    const shares = expenseShares(expense({ amount: 101n }))
    expect([...shares]).toEqual([
      ["alice", 34n],
      ["bob", 34n],
      ["carol", 33n],
    ])
    expect(total(shares)).toBe(101n)
  })

  it("sums to the amount exactly for every amount and roster size", () => {
    for (let members = 1; members <= 10; members++) {
      const between = Array.from({ length: members }, (_, i) => `m${String(i).padStart(2, "0")}`)
      for (let amount = 1n; amount <= 200n; amount++) {
        const shares = expenseShares(expense({ amount, between }))
        expect(total(shares)).toBe(amount)
        expect(shares.size).toBe(members)
      }
    }
  })

  it("does not care what order the members were listed in", () => {
    const forwards = expenseShares(expense({ amount: 100n, between: ["alice", "bob", "carol"] }))
    const backwards = expenseShares(expense({ amount: 100n, between: ["carol", "bob", "alice"] }))
    expect([...backwards]).toEqual([...forwards])
  })

  it("treats a tag's spelling as one member", () => {
    const shares = expenseShares(expense({ amount: 100n, between: ["  Alice ", "@BOB", "carol"] }))
    expect([...shares.keys()]).toEqual(["alice", "bob", "carol"])
  })

  it("splits a cost between one member as the whole cost", () => {
    expect([...expenseShares(expense({ amount: 4321n, between: ["bob"] }))]).toEqual([
      ["bob", 4321n],
    ])
  })
})

describe("expenseShares — weighted splits", () => {
  const shares = (amount: bigint, weights: bigint[], between = ["alice", "bob", "carol"]) =>
    expenseShares(expense({ amount, between, splitKind: "shares", weights }))

  it("divides in proportion to the weights", () => {
    expect([...shares(6000n, [1n, 2n, 3n])]).toEqual([
      ["alice", 1000n],
      ["bob", 2000n],
      ["carol", 3000n],
    ])
  })

  it("gives the remainder to the largest share first", () => {
    // 100 * [1,2,3] / 6 = [16, 33, 50] with 1 left over -> carol, who holds the largest share.
    const result = shares(100n, [1n, 2n, 3n])
    expect([...result]).toEqual([
      ["alice", 16n],
      ["bob", 33n],
      ["carol", 51n],
    ])
    expect(total(result)).toBe(100n)
  })

  it("breaks a tie in the share by tag order", () => {
    // 10 * [1,1,1] / 3 = [3,3,3] with 1 left over; all three tie, so alice takes it.
    expect([...shares(10n, [1n, 1n, 1n])]).toEqual([
      ["alice", 4n],
      ["bob", 3n],
      ["carol", 3n],
    ])
  })

  it("never lands a remainder atom on a zero-weight member", () => {
    const result = shares(1n, [1n, 1n, 0n])
    expect(result.get("carol")).toBe(0n)
    expect(total(result)).toBe(1n)
  })

  it("carries weights with the members when the list is reordered", () => {
    const forwards = shares(100n, [1n, 2n, 3n], ["alice", "bob", "carol"])
    const shuffled = shares(100n, [3n, 1n, 2n], ["carol", "alice", "bob"])
    expect([...shuffled]).toEqual([...forwards])
  })

  it("sums to the amount exactly across a sweep of weights", () => {
    for (let amount = 1n; amount <= 120n; amount++) {
      for (const weights of [
        [1n, 1n, 1n],
        [1n, 2n, 3n],
        [7n, 11n, 13n],
        [1n, 1n, 97n],
        [5n, 0n, 5n],
      ]) {
        expect(total(shares(amount, weights))).toBe(amount)
      }
    }
  })
})

describe("expenseShares — exact splits", () => {
  const exact = (amount: bigint, weights: bigint[]) =>
    expense({ amount, splitKind: "exact", weights })

  it("uses the stated parts verbatim", () => {
    expect([...expenseShares(exact(6000n, [1000n, 2000n, 3000n]))]).toEqual([
      ["alice", 1000n],
      ["bob", 2000n],
      ["carol", 3000n],
    ])
  })

  it("allows a part of zero", () => {
    expect([...expenseShares(exact(100n, [100n, 0n, 0n]))]).toEqual([
      ["alice", 100n],
      ["bob", 0n],
      ["carol", 0n],
    ])
  })

  it("rejects parts that do not sum to the total", () => {
    expect(expenseProblem(exact(6000n, [1000n, 2000n, 2999n]))).toBe(
      "exact parts must sum to the amount",
    )
    expect(() => expenseShares(exact(6000n, [1000n, 2000n, 3001n]))).toThrow(
      /exact parts must sum to the amount/,
    )
  })
})

describe("expenseProblem", () => {
  const cases: [string, Partial<GroupExpense>, RegExp][] = [
    ["a zero amount", { amount: 0n }, /positive/],
    ["a negative amount", { amount: -1n }, /positive/],
    ["an out-of-range amount", { amount: 1n << 200n }, /out of range/],
    ["an empty split", { between: [] }, /split between nobody/],
    ["a duplicate member", { between: ["alice", "Alice"] }, /duplicate member/],
    ["an empty member tag", { between: ["alice", "  "] }, /empty split member/],
    ["no payer", { payerTag: " " }, /no payer/],
    ["no recorder", { recordedBy: "" }, /no recorder/],
    ["no id", { id: "" }, /no id/],
    ["weights on an equal split", { weights: [1n, 1n, 1n] }, /takes no weights/],
    ["a short weight list", { splitKind: "shares", weights: [1n, 1n] }, /one weight per member/],
    ["missing weights", { splitKind: "shares" }, /one weight per member/],
    ["all-zero shares", { splitKind: "shares", weights: [0n, 0n, 0n] }, /not all be zero/],
    [
      "a negative weight",
      { splitKind: "shares", weights: [1n, -1n, 1n] },
      /non-negative and in range/,
    ],
    ["an unknown split kind", { splitKind: "half" as GroupSplitKind }, /unknown split kind/],
  ]

  for (const [name, override, expected] of cases) {
    it(`rejects ${name}`, () => {
      expect(expenseProblem(expense(override))).toMatch(expected)
    })
  }

  it("passes a sound expense", () => {
    expect(expenseProblem(expense())).toBeNull()
  })

  it("never throws on rubbish", () => {
    for (const junk of [null, undefined, 42, "expense", {}, []]) {
      expect(expenseProblem(junk as unknown as GroupExpense)).not.toBeNull()
    }
  })
})

describe("sanitizeExpenseDescription", () => {
  it("collapses whitespace and strips control characters", () => {
    expect(sanitizeExpenseDescription("  Taxi  to   the airport ")).toBe("Taxi to the airport")
  })

  it("truncates on a codepoint boundary at the byte cap", () => {
    expect(sanitizeExpenseDescription("e".repeat(80))).toBe("e".repeat(64))
    // Four bytes each: 16 fit, the 17th would overflow.
    expect(sanitizeExpenseDescription("\u{1F355}".repeat(20))).toBe("\u{1F355}".repeat(16))
  })

  it("returns an empty string rather than throwing on anything else", () => {
    for (const junk of [null, undefined, 42, {}, []]) {
      expect(sanitizeExpenseDescription(junk)).toBe("")
    }
  })
})
