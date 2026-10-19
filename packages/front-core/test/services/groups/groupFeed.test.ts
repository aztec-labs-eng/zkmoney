import { describe, expect, it } from "vitest"
import {
  aggregateReactions,
  buildGroupFeed,
  sanitizeGroupMessage,
  type GroupChatView,
  type GroupExpense,
  type GroupLedgerView,
  type GroupReaction,
} from "../../../src/index.js"

const G = "g1"

const expense = (id: string, recordedAt: number, recordedBy = "alice"): GroupExpense => ({
  id,
  groupId: G,
  payerTag: recordedBy,
  description: "dinner",
  amount: 600n,
  between: ["alice", "bob"],
  splitKind: "equal",
  recordedAt,
  recordedBy,
  signature: "0xs",
})

const reaction = (overrides: Partial<GroupReaction>): GroupReaction => ({
  groupId: G,
  targetId: "e1",
  symbol: "heart",
  action: "add",
  reactedBy: "bob",
  reactedAt: 1,
  signature: "0xs",
  ...overrides,
})

const emptyLedger = (): GroupLedgerView => ({
  expenses: [],
  voided: [],
  voids: [],
  rounds: [],
  settled: [],
  malformed: 0,
})

const emptyChat = (): GroupChatView => ({ messages: [], reactions: [], nudges: [], malformed: 0 })

describe("aggregateReactions", () => {
  it("counts live adds per target and symbol, in the fixed symbol order", () => {
    const summary = aggregateReactions(
      [
        reaction({ symbol: "fire", reactedBy: "carol" }),
        reaction({ symbol: "heart", reactedBy: "bob" }),
        reaction({ symbol: "heart", reactedBy: "@Alice" }),
        reaction({ targetId: "m1", symbol: "laugh", reactedBy: "bob" }),
      ],
      "alice",
    )
    expect(summary.get("e1")).toEqual([
      { symbol: "heart", count: 2, by: ["alice", "bob"], mine: true },
      { symbol: "fire", count: 1, by: ["carol"], mine: false },
    ])
    expect(summary.get("m1")).toEqual([{ symbol: "laugh", count: 1, by: ["bob"], mine: false }])
  })

  it("lets the newest event win, a remove winning a tie, whatever the arrival order", () => {
    const events = [
      reaction({ reactedAt: 1 }),
      reaction({ action: "remove", reactedAt: 2 }),
      reaction({ reactedAt: 3, reactedBy: "carol" }),
      reaction({ action: "remove", reactedAt: 3, reactedBy: "carol" }),
    ]
    expect(aggregateReactions(events).get("e1")).toBeUndefined()
    expect(aggregateReactions([...events].reverse()).get("e1")).toBeUndefined()
    expect(aggregateReactions([...events, reaction({ reactedAt: 4 })]).get("e1")).toEqual([
      { symbol: "heart", count: 1, by: ["bob"], mine: false },
    ])
  })
})

describe("buildGroupFeed", () => {
  it("merges every kind into one time-ordered list with reactions attached", () => {
    const voided = expense("e0", 5)
    const ledger: GroupLedgerView = {
      ...emptyLedger(),
      expenses: [expense("e1", 10)],
      voided: [voided],
      voids: [{ groupId: G, expenseId: "e0", recordedBy: "alice", signature: "0xs", voidedAt: 15 }],
      rounds: [
        {
          groupId: G,
          round: "r1",
          edges: [{ fromTag: "bob", toTag: "alice", amount: 300n }],
          proposedBy: "alice",
          proposedAt: 30,
          signature: "0xs",
        },
      ],
      settled: [
        {
          groupId: G,
          fromTag: "bob",
          toTag: "alice",
          amount: 300n,
          txHash: "0xtx",
          round: "r1",
          settledAt: 50,
        },
      ],
    }
    const chat: GroupChatView = {
      ...emptyChat(),
      messages: [{ groupId: G, id: "m1", text: "hi", sentBy: "bob", sentAt: 10, signature: "0xs" }],
      nudges: [
        { groupId: G, id: "n1", fromTag: "alice", toTag: "bob", nudgedAt: 40, signature: "0xs" },
      ],
      reactions: [reaction({ targetId: "r1", symbol: "thumbs" }), reaction({ targetId: "m1" })],
    }

    const feed = buildGroupFeed(ledger, chat, "bob")
    expect(feed.map((item) => [item.kind, item.at])).toEqual([
      ["expense", 5],
      ["expense", 10],
      ["message", 10],
      ["void", 15],
      ["round", 30],
      ["nudge", 40],
      ["settled", 50],
    ])
    expect(feed[0]).toMatchObject({ kind: "expense", voided: true })
    expect(feed[1]).toMatchObject({ kind: "expense", voided: false })
    expect(feed.find((i) => i.id === "r1")?.reactions).toEqual([
      { symbol: "thumbs", count: 1, by: ["bob"], mine: true },
    ])
    expect(feed.find((i) => i.id === "m1")?.reactions).toHaveLength(1)
    expect(feed.find((i) => i.id === "e1")?.reactions).toEqual([])
  })

  it("places an unstamped paid edge at its round", () => {
    const ledger: GroupLedgerView = {
      ...emptyLedger(),
      expenses: [expense("e1", 10)],
      rounds: [
        {
          groupId: G,
          round: "r1",
          edges: [{ fromTag: "bob", toTag: "alice", amount: 300n }],
          proposedBy: "alice",
          proposedAt: 30,
          signature: "0xs",
        },
      ],
      settled: [
        { groupId: G, fromTag: "bob", toTag: "alice", amount: 300n, txHash: "0xtx", round: "r1" },
      ],
    }
    expect(buildGroupFeed(ledger, emptyChat()).map((i) => [i.kind, i.at])).toEqual([
      ["expense", 10],
      ["round", 30],
      ["settled", 30],
    ])
  })

  it("hides a void signed by someone other than the recorder", () => {
    const ledger: GroupLedgerView = {
      ...emptyLedger(),
      voided: [expense("e0", 5)],
      voids: [{ groupId: G, expenseId: "e0", recordedBy: "bob", signature: "0xs", voidedAt: 6 }],
    }
    expect(buildGroupFeed(ledger, emptyChat()).map((i) => i.kind)).toEqual(["expense"])
  })
})

describe("sanitizeGroupMessage", () => {
  it("strips control characters, collapses whitespace and caps at 280 bytes", () => {
    expect(sanitizeGroupMessage("  hi\n\tthere\u0000 ")).toBe("hi there")
    expect(new TextEncoder().encode(sanitizeGroupMessage("\u{1F600}".repeat(100))).length).toBe(280)
    expect(sanitizeGroupMessage(42)).toBe("")
  })
})
