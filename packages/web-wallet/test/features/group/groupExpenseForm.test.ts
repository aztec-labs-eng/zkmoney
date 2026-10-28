// @vitest-environment node
/** The add-expense form's gate. Submission is only ever offered when front-core's own
 *  `expenseProblem` is happy with the entry, so this checks that text becomes exactly the shape
 *  every other device will judge — atomic amounts, normalized tags, and a refusal in the app's
 *  words for everything else. */
import { describe, expect, it } from "vitest"
import { expenseProblem } from "@obsidion/front-core"
import { composeExpense, exactRemainder } from "../../../src/features/group/expenseForm"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const IDENTITY = { id: "e1", recordedAt: 1_700_000_000_000 }

const form = (over: Record<string, unknown> = {}) => ({
  groupId: "1700000000-ab12cd",
  payerTag: "alice",
  description: "Dinner",
  amount: "60",
  between: ["alice", "bob", "carol"],
  splitKind: "equal" as const,
  recordedBy: "alice",
  decimals: DECIMALS,
  ...over,
})

describe("composeExpense", () => {
  it("turns a typed equal split into an entry front-core accepts", () => {
    const { expense, problem } = composeExpense(form(), IDENTITY)
    expect(problem).toBeUndefined()
    expect(expense).toMatchObject({
      id: "e1",
      groupId: "1700000000-ab12cd",
      payerTag: "alice",
      description: "Dinner",
      amount: usd(60),
      between: ["alice", "bob", "carol"],
      splitKind: "equal",
      recordedBy: "alice",
    })
    expect(expense!.weights).toBeUndefined()
    expect(expenseProblem({ ...expense!, signature: "0x" })).toBeNull()
  })

  it("normalizes tags and drops duplicates so one member is not two", () => {
    const { expense } = composeExpense(
      form({ payerTag: "@Alice", between: ["@Alice", "alice", "BOB"] }),
      IDENTITY,
    )
    expect(expense!.payerTag).toBe("alice")
    expect(expense!.between).toEqual(["alice", "bob"])
  })

  it("refuses an entry split between nobody", () => {
    expect(composeExpense(form({ between: [] }), IDENTITY).problem).toBe(
      "Pick who this is split between.",
    )
  })

  it("refuses an entry with nothing said about what it was for", () => {
    expect(composeExpense(form({ description: "   " }), IDENTITY).problem).toBe(
      "Say what it was for.",
    )
  })

  it("refuses an unreadable or zero amount rather than recording nothing", () => {
    expect(composeExpense(form({ amount: "abc" }), IDENTITY).problem).toBe("Enter a valid amount.")
    expect(composeExpense(form({ amount: "0" }), IDENTITY).problem).toBe("Enter an amount.")
    expect(composeExpense(form({ amount: "-5" }), IDENTITY).problem).toBe("Enter a valid amount.")
  })

  describe("shares", () => {
    const shares = (weights: Record<string, string>) =>
      composeExpense(form({ splitKind: "shares", weights }), IDENTITY)

    it("carries one whole-number weight per member, in roster order", () => {
      const { expense, problem } = shares({ alice: "2", bob: "1", carol: "1" })
      expect(problem).toBeUndefined()
      expect(expense!.weights).toEqual([2n, 1n, 1n])
    })

    it("asks for a share from everyone it is split between", () => {
      expect(shares({ alice: "2", bob: "1" }).problem).toBe("Give everyone a share.")
    })

    it("refuses a fractional share", () => {
      expect(shares({ alice: "1.5", bob: "1", carol: "1" }).problem).toBe(
        "Shares are whole numbers.",
      )
    })

    it("refuses a split where nobody has a share", () => {
      expect(shares({ alice: "0", bob: "0", carol: "0" }).problem).toBe(
        "Shares are at least 1. Leave out anyone who owes nothing.",
      )
    })

    it("refuses a zero share for anyone included, since the wire refuses a zero weight", () => {
      expect(shares({ alice: "2", bob: "0", carol: "1" }).problem).toBe(
        "Shares are at least 1. Leave out anyone who owes nothing.",
      )
    })
  })

  describe("exact amounts", () => {
    const exact = (weights: Record<string, string>, amount = "60") =>
      composeExpense(form({ splitKind: "exact", amount, weights }), IDENTITY)

    it("carries the parts as atomic amounts", () => {
      const { expense, problem } = exact({ alice: "30", bob: "20", carol: "10" })
      expect(problem).toBeUndefined()
      expect(expense!.weights).toEqual([usd(30), usd(20), usd(10)])
    })

    it("refuses parts that do not add up to the total", () => {
      expect(exact({ alice: "30", bob: "20", carol: "5" }).problem).toBe(
        "The parts have to add up to the total.",
      )
    })

    it("refuses an unreadable part", () => {
      expect(exact({ alice: "30", bob: "x", carol: "10" }).problem).toBe("Enter valid amounts.")
    })

    it("asks for every part before it will judge the total", () => {
      expect(exact({ alice: "30", bob: "20" }).problem).toBe("Enter every amount.")
    })

    it("refuses a zero part for anyone included, since the wire refuses a zero weight", () => {
      expect(exact({ alice: "40", bob: "0", carol: "20" }).problem).toBe(
        "Every part is more than zero. Leave out anyone who owes nothing.",
      )
    })
  })
})

describe("exactRemainder", () => {
  const between = ["alice", "bob", "carol"]

  it("says what is still to assign", () => {
    expect(exactRemainder("60", { alice: "30", bob: "20" }, between, DECIMALS)).toBe(usd(10))
  })

  it("goes negative once the parts overshoot", () => {
    expect(exactRemainder("60", { alice: "40", bob: "40" }, between, DECIMALS)).toBe(-usd(20))
  })

  it("is undefined while anything is unreadable", () => {
    expect(exactRemainder("60", { alice: "x" }, between, DECIMALS)).toBeUndefined()
    expect(exactRemainder("nope", {}, between, DECIMALS)).toBeUndefined()
  })
})
