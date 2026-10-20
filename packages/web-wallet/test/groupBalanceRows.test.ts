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
  heroSub,
  inSentence,
  money,
  myBalance,
  owedFor,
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
    expect(rows.map((r) => r.tone)).toEqual(["green", "warn", "warn"])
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

describe("myBalance", () => {
  it("is the viewer's own position, said as a list row would say it", () => {
    expect(myBalance(groupNets([expense()], ROSTER), DECIMALS, "me")).toEqual({
      text: "You owe $20",
      tone: "warn",
    })
    expect(myBalance(groupNets([expense()], ROSTER), DECIMALS, "alice")?.text).toBe(
      "You're owed $40",
    )
    expect(myBalance(groupNets([], ROSTER), DECIMALS, "me")?.text).toBe("Settled")
  })

  it("is undefined for somebody outside the roster", () => {
    expect(myBalance(groupNets([], ROSTER), DECIMALS, "nobody")).toBeUndefined()
  })
})

describe("heroSub", () => {
  it("names who is owed most beside a viewer who owes, and who owes most beside one who is owed", () => {
    const nets = groupNets([expense()], ROSTER)
    expect(heroSub(nets, DECIMALS, "me", label, 1)).toBe("Sally is owed $40 · 1 cost")
    expect(heroSub(nets, DECIMALS, "alice", label, 1)).toBe("Bob owes $20 · 1 cost")
  })

  it("says nothing has been added to an empty group", () => {
    expect(heroSub(groupNets([], ROSTER), DECIMALS, "me", label, 0)).toBe("Nothing added yet")
  })
})

describe("owedFor", () => {
  it("lists the costs that payer covered which the viewer shares in", () => {
    const costs = [
      expense({ id: "e1", description: "Dinner" }),
      expense({ id: "e2", description: "Taxi", between: ["alice", "bob"] }),
      expense({ id: "e3", description: "Bread", payerTag: "bob" }),
    ]
    expect(owedFor(costs, "alice", "me")).toBe("Dinner")
    const many = ["A", "B", "C", "D"].map((d, i) => expense({ id: `m${i}`, description: d }))
    expect(owedFor(many, "alice", "me")).toBe("A, B and 2 more")
  })

  it("reads mid-sentence in lower case, leaving acronyms alone", () => {
    const costs = [
      expense({ id: "e1", description: "Dinner" }),
      expense({ id: "e2", description: "BBQ" }),
    ]
    expect(owedFor(costs, "alice", "me", inSentence)).toBe("dinner and BBQ")
  })
})

describe("heroPosition", () => {
  it("gives the viewer their own side of it, with the sign carried as colour", () => {
    expect(heroPosition(groupNets([expense()], ROSTER), DECIMALS, "me")).toEqual({
      label: "You owe",
      amount: "$20.00",
      tone: "warn",
      figure: true,
    })
    expect(heroPosition(groupNets([expense()], ROSTER), DECIMALS, "alice")).toEqual({
      label: "You're owed",
      amount: "$40.00",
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
    expect(rows.map((r) => r.text)).toEqual(["Bob owes Sally $20", "You owe Sally $20"])
    expect(rows.map((r) => r.line)).toEqual(["Bob to Sally · $20", "You to Sally · $20"])
    expect(rows.map((r) => r.direction)).toEqual([undefined, "owe"])
  })

  it("marks the viewer's incoming edge as owed, not as something to pay", () => {
    const edges = settleUp(groupNets([expense({ payerTag: "me" })], ROSTER))
    const rows = settlementRows(edges, DECIMALS, "me", label)
    expect(rows.map((r) => r.text)).toEqual(["Sally owes you $20", "Bob owes you $20"])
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
    expect(row).toMatchObject({
      title: "Ski trip",
      sub: "3 members · 1 cost",
      balance: { text: "You owe $20", tone: "warn" },
    })
  })

  it("names a pot its row shows no strip for, ahead of the costs", () => {
    const ledger = { ...emptyLedger, expenses: [expense()] }
    expect(groupRow(group, ledger, DECIMALS, "me", true).sub).toBe("3 members · 1 pot")
    expect(groupRow(group, emptyLedger, DECIMALS, "me", true).sub).toBe("3 members · 1 pot")
    expect(groupRow(group, emptyLedger, DECIMALS, "me").balance?.text).toBe("Settled")
  })

  it("holds back a balance while the ledger has not been read", () => {
    expect(groupRow(group, undefined, DECIMALS, "me")).toMatchObject({ sub: "3 members" })
    expect(groupRow(group, undefined, DECIMALS, "me").balance).toBeUndefined()
  })

  it("says so rather than showing a balance when the ledger and the roster disagree", () => {
    const stranger = expense({ payerTag: "mallory", between: ["mallory"] })
    const row = groupRow(group, { ...emptyLedger, expenses: [stranger] }, DECIMALS, "me")
    expect(row.balance).toEqual({ text: "Doesn't add up", tone: "pink" })
  })
})

describe("money", () => {
  it("renders an absolute figure, sign carried by the words around it", () => {
    expect(money(usd(40), DECIMALS)).toBe("$40")
    expect(money(-usd(40), DECIMALS)).toBe("$40")
    expect(money(usd(0.5), DECIMALS)).toBe("$0.50")
  })
})
