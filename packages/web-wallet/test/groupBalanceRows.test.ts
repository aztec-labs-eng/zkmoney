// @vitest-environment node
/** How balances and a settle-up plan read on screen. Nets sum to zero, so the panel is a closed
 *  loop: somebody owed is somebody else owing, and a member at exactly zero is settled up rather
 *  than "owed $0.00". The viewer is addressed in the second person throughout. */
import { describe, expect, it } from "vitest"
import { groupNets, settleUp, type GroupExpense } from "@obsidion/front-core"
import {
  balanceRows,
  expenseShareLine,
  heroPosition,
  money,
  myBalanceLine,
  settlementRows,
} from "../src/features/group/balanceRows"
import { groupRow } from "../src/features/group/groupRows"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const ROSTER = ["alice", "bob", "me"]
const label = (tag: string) => ({ alice: "Sally", bob: "Bob", me: "Me" }[tag] ?? `@${tag}`)

const expense = (over: Partial<GroupExpense> = {}): GroupExpense => ({
  id: "e1",
  groupId: "g1",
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

const emptyLedger = { expenses: [], voided: [], voids: [], rounds: [], settled: [], malformed: 0 }

describe("balanceRows", () => {
  it("says who is owed, who owes, and who is square", () => {
    // Sally fronted $60 for three, so she is owed $40 and the other two owe $20 each.
    const rows = balanceRows(groupNets([expense()], ROSTER), DECIMALS, "me", label)
    expect(rows.map((r) => `${r.label} ${r.detail}`)).toEqual([
      "Sally is owed $40",
      "Bob owes $20",
      "You owe $20",
    ])
    expect(rows.map((r) => r.tone)).toEqual(["green", "pink", "pink"])
  })

  it("names a zero position as settled up rather than an amount", () => {
    const rows = balanceRows(groupNets([], ROSTER), DECIMALS, "me", label)
    expect(rows.map((r) => r.detail)).toEqual(["is settled up", "is settled up", "settled up"])
    expect(rows.every((r) => r.tone === undefined)).toBe(true)
  })

  it("addresses the viewer in the second person on both sides", () => {
    const rows = balanceRows(
      groupNets([expense({ payerTag: "me" })], ROSTER),
      DECIMALS,
      "me",
      label,
    )
    expect(rows.find((r) => r.tag === "me")!.detail).toBe("are owed $40")
    expect(rows.find((r) => r.tag === "alice")!.detail).toBe("owes $20")
  })
})

describe("myBalanceLine", () => {
  it("is the viewer's own position, said as a list row would say it", () => {
    expect(myBalanceLine(groupNets([expense()], ROSTER), DECIMALS, "me")).toBe("you owe $20")
    expect(myBalanceLine(groupNets([expense()], ROSTER), DECIMALS, "alice")).toBe(
      "you are owed $40",
    )
    expect(myBalanceLine(groupNets([], ROSTER), DECIMALS, "me")).toBe("you are settled up")
  })

  it("is undefined for somebody outside the roster", () => {
    expect(myBalanceLine(groupNets([], ROSTER), DECIMALS, "nobody")).toBeUndefined()
  })
})

describe("heroPosition", () => {
  it("gives the viewer their own side of it, with the sign carried as colour", () => {
    expect(heroPosition(groupNets([expense()], ROSTER), DECIMALS, "me")).toEqual({
      label: "You owe",
      amount: "$20",
      tone: "pink",
      figure: true,
    })
    expect(heroPosition(groupNets([expense()], ROSTER), DECIMALS, "alice")).toEqual({
      label: "You are owed",
      amount: "$40",
      tone: "green",
      figure: true,
    })
  })

  it("names a zero position rather than showing a zero figure", () => {
    expect(heroPosition(groupNets([], ROSTER), DECIMALS, "me")).toMatchObject({
      amount: "Settled up",
      figure: false,
    })
  })

  it("says so rather than deriving a figure from arithmetic that was rejected", () => {
    expect(heroPosition(undefined, DECIMALS, "me")).toMatchObject({
      amount: "Not adding up",
      figure: false,
    })
  })

  it("holds back a position for somebody outside the roster", () => {
    expect(heroPosition(groupNets([], ROSTER), DECIMALS, "nobody")).toMatchObject({
      amount: "Not in this group",
      figure: false,
    })
  })
})

describe("settlementRows", () => {
  it("says each netted transfer plainly, from the viewer's side", () => {
    const edges = settleUp(groupNets([expense()], ROSTER))
    const rows = settlementRows(edges, DECIMALS, "me", label)
    expect(rows.map((r) => r.text)).toEqual(["Bob pays Sally $20", "You pay Sally $20"])
    expect(rows.map((r) => r.direction)).toEqual([undefined, "owe"])
  })

  it("marks the viewer's incoming edge as owed, not as something to pay", () => {
    const edges = settleUp(groupNets([expense({ payerTag: "me" })], ROSTER))
    const rows = settlementRows(edges, DECIMALS, "me", label)
    expect(rows.map((r) => r.text)).toEqual(["Sally pays you $20", "Bob pays you $20"])
    expect(rows.every((r) => r.direction === "owed")).toBe(true)
  })

  it("carries the paid state and its transfer through", () => {
    const rows = settlementRows(
      [{ fromTag: "me", toTag: "alice", amount: usd(20), paid: true, txHash: "0xabc" }],
      DECIMALS,
      "me",
      label,
    )
    expect(rows[0]).toMatchObject({ paid: true, txHash: "0xabc", direction: "owe" })
  })
})

describe("expenseShareLine", () => {
  it("names the viewer's own share, and says when they are not in the split", () => {
    expect(expenseShareLine(usd(20), DECIMALS, false)).toBe("your share $20")
    expect(expenseShareLine(undefined, DECIMALS, false)).toBe("not your share")
    expect(expenseShareLine(undefined, DECIMALS, true)).toBe("you paid")
  })
})

describe("groupRow", () => {
  const group = {
    groupId: "g1",
    name: "Ski trip",
    members: ROSTER.map((tag) => ({ tag })),
    role: "joined" as const,
    createdAt: 1,
  }

  it("leads with the viewer's own balance, never a pooled total", () => {
    const row = groupRow(group, { ...emptyLedger, expenses: [expense()] }, DECIMALS, "me")
    expect(row).toMatchObject({ title: "Ski trip", detail: "you owe $20", memberCount: 3 })
  })

  it("says a group with nothing in it has nothing in it", () => {
    expect(groupRow(group, emptyLedger, DECIMALS, "me").detail).toBe("nothing added yet")
  })

  it("falls back to the member count while the ledger has not been read", () => {
    expect(groupRow(group, undefined, DECIMALS, "me").detail).toBe("3 members")
  })

  it("says so rather than showing a balance when the ledger and the roster disagree", () => {
    const stranger = expense({ payerTag: "mallory", between: ["mallory"] })
    const row = groupRow(group, { ...emptyLedger, expenses: [stranger] }, DECIMALS, "me")
    expect(row.detail).toBe("these costs don't add up")
  })
})

describe("money", () => {
  it("renders an absolute figure, sign carried by the words around it", () => {
    expect(money(usd(40), DECIMALS)).toBe("$40")
    expect(money(-usd(40), DECIMALS)).toBe("$40")
    expect(money(usd(0.5), DECIMALS)).toBe("$0.5")
  })
})
