import { describe, expect, it } from "vitest"
import {
  GROUP_LEDGER_STORAGE_PREFIX,
  GroupLedgerStore,
  groupNets,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupSettledEdge,
  type GroupSettlementRound,
} from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const GROUP = "g1"
const key = `${GROUP_LEDGER_STORAGE_PREFIX}${GROUP}`

function expense(overrides: Partial<GroupExpense> = {}): GroupExpense {
  return {
    id: "e1",
    groupId: GROUP,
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

const voided = (overrides: Partial<GroupExpenseVoid> = {}): GroupExpenseVoid => ({
  groupId: GROUP,
  expenseId: "e1",
  recordedBy: "alice",
  signature: "0x" + "cd".repeat(64),
  ...overrides,
})

const store = () => new GroupLedgerStore(new InMemoryStorageAdapter())

describe("GroupLedgerStore — expenses", () => {
  it("round-trips an expense, bigints and all", async () => {
    const s = store()
    expect(await s.addExpense(GROUP, expense())).toEqual({ inserted: true })
    const [row] = await s.listExpenses(GROUP)
    expect(row).toEqual(expense())
    expect(typeof row.amount).toBe("bigint")
  })

  it("round-trips weights as bigints", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ splitKind: "shares", weights: [1n, 2n, 3n] }))
    expect((await s.listExpenses(GROUP))[0].weights).toEqual([1n, 2n, 3n])
  })

  it("dedupes on the expense id", async () => {
    const s = store()
    await s.addExpense(GROUP, expense())
    expect(await s.addExpense(GROUP, expense({ description: "different" }))).toEqual({
      inserted: false,
    })
    expect(await s.listExpenses(GROUP)).toHaveLength(1)
  })

  it("keeps groups apart", async () => {
    const s = store()
    await s.addExpense(GROUP, expense())
    await s.addExpense("g2", expense({ groupId: "g2", id: "e9" }))
    expect(await s.listExpenses(GROUP)).toHaveLength(1)
    expect((await s.listExpenses("g2"))[0].id).toBe("e9")
  })

  it("returns expenses oldest first, ties broken by id", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ id: "c", recordedAt: 30 }))
    await s.addExpense(GROUP, expense({ id: "b", recordedAt: 10 }))
    await s.addExpense(GROUP, expense({ id: "a", recordedAt: 10 }))
    expect((await s.listExpenses(GROUP)).map((e) => e.id)).toEqual(["a", "b", "c"])
  })

  it("appends rather than rewrites — an earlier row survives a later write", async () => {
    const adapter = new InMemoryStorageAdapter()
    const s = new GroupLedgerStore(adapter)
    await s.addExpense(GROUP, expense({ id: "e1" }))
    const afterFirst = JSON.parse((await adapter.getItem(key))!)
    await s.addExpense(GROUP, expense({ id: "e2" }))
    const afterSecond = JSON.parse((await adapter.getItem(key))!)
    expect(afterSecond.expenses[0]).toEqual(afterFirst.expenses[0])
    expect(afterSecond.expenses).toHaveLength(2)
  })

  it("notifies subscribers on every write", async () => {
    const s = store()
    const seen: string[] = []
    const off = s.subscribe((id) => seen.push(id))
    await s.addExpense(GROUP, expense())
    await s.addVoid(GROUP, voided())
    off()
    await s.addExpense(GROUP, expense({ id: "e2" }))
    expect(seen).toEqual([GROUP, GROUP])
  })
})

describe("GroupLedgerStore — voids", () => {
  it("applies the recorder's own void at read time", async () => {
    const s = store()
    await s.addExpense(GROUP, expense())
    await s.addVoid(GROUP, voided())
    const ledger = await s.list(GROUP)
    expect(ledger.expenses).toEqual([])
    expect(ledger.voided.map((e) => e.id)).toEqual(["e1"])
  })

  it("ignores a void from anybody but the recorder", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ recordedBy: "alice" }))
    await s.addVoid(GROUP, voided({ recordedBy: "bob" }))
    const ledger = await s.list(GROUP)
    expect(ledger.expenses.map((e) => e.id)).toEqual(["e1"])
    expect(ledger.voided).toEqual([])
    // The row is still kept — it just does nothing.
    expect(ledger.voids).toHaveLength(1)
  })

  it("does not care how the recorder's tag is spelled", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ recordedBy: "Alice" }))
    await s.addVoid(GROUP, voided({ recordedBy: "@alice" }))
    expect(await s.listExpenses(GROUP)).toEqual([])
  })

  it("leaves a void for an unknown expense inert", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ id: "e1" }))
    expect(await s.addVoid(GROUP, voided({ expenseId: "nope" }))).toEqual({ inserted: true })
    const ledger = await s.list(GROUP)
    expect(ledger.expenses.map((e) => e.id)).toEqual(["e1"])
    expect(ledger.voided).toEqual([])
  })

  it("applies a void that arrived before its expense", async () => {
    const s = store()
    await s.addVoid(GROUP, voided())
    await s.addExpense(GROUP, expense())
    expect(await s.listExpenses(GROUP)).toEqual([])
  })

  it("dedupes a repeated void from the same member", async () => {
    const s = store()
    await s.addVoid(GROUP, voided())
    expect(await s.addVoid(GROUP, voided())).toEqual({ inserted: false })
    expect((await s.list(GROUP)).voids).toHaveLength(1)
  })

  it("voids only the entry it names", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ id: "e1" }))
    await s.addExpense(GROUP, expense({ id: "e2" }))
    await s.addVoid(GROUP, voided({ expenseId: "e1" }))
    expect((await s.listExpenses(GROUP)).map((e) => e.id)).toEqual(["e2"])
  })

  it("supports the correct-by-void-and-re-add flow", async () => {
    const s = store()
    await s.addExpense(GROUP, expense({ id: "e1", amount: 6000n }))
    await s.addVoid(GROUP, voided({ expenseId: "e1" }))
    await s.addExpense(GROUP, expense({ id: "e2", amount: 9000n }))
    const live = await s.listExpenses(GROUP)
    expect(live.map((e) => e.amount)).toEqual([9000n])
    expect(groupNets(live, ["alice", "bob", "carol"]).map((m) => m.net)).toEqual([
      6000n,
      -3000n,
      -3000n,
    ])
  })
})

describe("GroupLedgerStore — malformed rows", () => {
  const seed = async (ledger: unknown) => {
    const adapter = new InMemoryStorageAdapter()
    await adapter.setItem(key, JSON.stringify(ledger))
    return new GroupLedgerStore(adapter)
  }

  it("reads an unparseable key as an empty ledger", async () => {
    const adapter = new InMemoryStorageAdapter()
    await adapter.setItem(key, "{not json")
    const ledger = await new GroupLedgerStore(adapter).list(GROUP)
    expect(ledger.expenses).toEqual([])
    expect(ledger.malformed).toBe(0)
  })

  it("reads a missing key as an empty ledger", async () => {
    expect((await store().list(GROUP)).expenses).toEqual([])
  })

  it("skips a bad row and keeps the rest of the ledger", async () => {
    const good = JSON.parse(JSON.stringify({ ...expense(), amount: "6000" }))
    const s = await seed({
      expenses: [
        good,
        null,
        42,
        { ...good, id: "x1", amount: "not-a-number" },
        { ...good, id: "x2", amount: "-5" },
        { ...good, id: "x3", between: [] },
        { ...good, id: "x4", splitKind: "half" },
        { ...good, id: "x5", recordedAt: 1.5 },
        { ...good, id: "x6", signature: "" },
        { ...good, id: "x7", weights: ["1", "oops"] },
        { ...good, id: "e2", recordedAt: 1_700_000_000_001 },
      ],
      voids: [{ nope: true }],
      rounds: [{ groupId: GROUP, round: "0xr", edges: "not-a-list" }],
      settled: [{ groupId: GROUP }],
    })
    const ledger = await s.list(GROUP)
    expect(ledger.expenses.map((e) => e.id)).toEqual(["e1", "e2"])
    expect(ledger.malformed).toBe(12)
  })

  it("tolerates a top-level shape that is not a ledger", async () => {
    const s = await seed({ expenses: "nope", voids: null })
    const ledger = await s.list(GROUP)
    expect(ledger.expenses).toEqual([])
    expect(ledger.malformed).toBe(0)
  })

  it("keeps a bad row from breaking the totals of the good ones", async () => {
    const good = JSON.parse(JSON.stringify({ ...expense(), amount: "6000" }))
    const s = await seed({ expenses: [good, { ...good, id: "bad", amount: null }] })
    const live = await s.listExpenses(GROUP)
    expect(groupNets(live, ["alice", "bob", "carol"]).map((m) => m.net)).toEqual([
      4000n,
      -2000n,
      -2000n,
    ])
  })
})

describe("GroupLedgerStore — rounds and settled edges", () => {
  const round: GroupSettlementRound = {
    groupId: GROUP,
    round: "0xr1",
    edges: [{ fromTag: "bob", toTag: "alice", amount: 2000n }],
    proposedBy: "alice",
    proposedAt: 1_700_000_100_000,
    signature: "0x" + "ef".repeat(64),
  }
  const edge: GroupSettledEdge & { round: string } = {
    groupId: GROUP,
    round: "0xr1",
    fromTag: "bob",
    toTag: "alice",
    amount: 2000n,
    txHash: "0xaa",
  }

  it("round-trips a signed round", async () => {
    const s = store()
    expect(await s.addRound(GROUP, round)).toEqual({ inserted: true })
    expect((await s.list(GROUP)).rounds).toEqual([round])
  })

  it("treats a repeat of the same round as a no-op", async () => {
    const s = store()
    await s.addRound(GROUP, round)
    expect(await s.addRound(GROUP, { ...round, proposedBy: "bob" })).toEqual({ inserted: false })
    expect((await s.list(GROUP)).rounds).toHaveLength(1)
  })

  it("does not dedupe a later round against an earlier one", async () => {
    const s = store()
    await s.addRound(GROUP, round)
    await s.addRound(GROUP, { ...round, round: "0xr2" })
    expect((await s.list(GROUP)).rounds.map((r) => r.round)).toEqual(["0xr1", "0xr2"])
  })

  it("dedupes a settled edge on its round and direction", async () => {
    const s = store()
    await s.addSettledEdge(GROUP, edge)
    expect(await s.addSettledEdge(GROUP, { ...edge, txHash: "0xbb" })).toEqual({ inserted: false })
    // The reverse direction is a different edge.
    expect(await s.addSettledEdge(GROUP, { ...edge, fromTag: "alice", toTag: "bob" })).toEqual({
      inserted: true,
    })
    // So is the same edge in another round.
    expect(await s.addSettledEdge(GROUP, { ...edge, round: "0xr2" })).toEqual({ inserted: true })
  })

  it("settling never removes an expense", async () => {
    const s = store()
    await s.addExpense(GROUP, expense())
    await s.addRound(GROUP, round)
    await s.addSettledEdge(GROUP, edge)
    await s.addSettledEdge(GROUP, { ...edge, fromTag: "carol", txHash: "0xbb" })
    const ledger = await s.list(GROUP)
    expect(ledger.expenses).toHaveLength(1)
    expect(groupNets(ledger.expenses, ["alice", "bob", "carol"], ledger.settled)).toEqual([
      { tag: "alice", paid: 6000n, owed: 2000n, settled: -4000n, net: 0n },
      { tag: "bob", paid: 0n, owed: 2000n, settled: 2000n, net: 0n },
      { tag: "carol", paid: 0n, owed: 2000n, settled: 2000n, net: 0n },
    ])
  })

  it("clears one group without touching another", async () => {
    const s = store()
    await s.addExpense(GROUP, expense())
    await s.addExpense("g2", expense({ groupId: "g2" }))
    await s.clear(GROUP)
    expect(await s.listExpenses(GROUP)).toEqual([])
    expect(await s.listExpenses("g2")).toHaveLength(1)
  })
})

describe("GroupLedgerStore chat", () => {
  const message = {
    groupId: GROUP,
    id: "m1",
    text: "hi",
    sentBy: "alice",
    sentAt: 2,
    signature: "0xs",
  }
  const nudge = {
    groupId: GROUP,
    id: "n1",
    fromTag: "alice",
    toTag: "bob",
    amount: 5n,
    nudgedAt: 3,
    signature: "0xs",
  }
  const reaction = {
    groupId: GROUP,
    targetId: "e1",
    symbol: "heart" as const,
    action: "add" as const,
    reactedBy: "bob",
    reactedAt: 4,
    signature: "0xs",
  }

  it("dedupes messages and nudges per author and id, and keeps them through ledger writes", async () => {
    const s = store()
    expect(await s.addMessage(GROUP, message)).toEqual({ inserted: true })
    expect(await s.addMessage(GROUP, { ...message, sentBy: "@Alice" })).toEqual({ inserted: false })
    // Another author reusing the id is a different message.
    expect(await s.addMessage(GROUP, { ...message, sentBy: "bob" })).toEqual({ inserted: true })
    expect(await s.addNudge(GROUP, nudge)).toEqual({ inserted: true })
    expect(await s.addNudge(GROUP, nudge)).toEqual({ inserted: false })
    await s.addExpense(GROUP, expense())

    const chat = await s.listChat(GROUP)
    expect(chat.messages).toHaveLength(2)
    expect(chat.nudges).toEqual([nudge])
    expect((await s.list(GROUP)).expenses).toHaveLength(1)
  })

  it("holds one reaction per member and symbol, replaced only by a newer event", async () => {
    const s = store()
    expect(await s.addReaction(GROUP, reaction)).toEqual({ inserted: true })
    expect(await s.addReaction(GROUP, { ...reaction, reactedAt: 3 })).toEqual({ inserted: false })
    expect(await s.addReaction(GROUP, { ...reaction, action: "remove" })).toEqual({
      inserted: true,
    })
    expect(await s.addReaction(GROUP, reaction)).toEqual({ inserted: false })
    expect((await s.listChat(GROUP)).reactions).toEqual([{ ...reaction, action: "remove" }])
  })

  it("drops a malformed chat row on its own and reads a pre-chat ledger as empty chat", async () => {
    const adapter = new InMemoryStorageAdapter()
    await adapter.setItem(key, JSON.stringify({ expenses: [], messages: [message, { id: 7 }] }))
    const chat = await new GroupLedgerStore(adapter).listChat(GROUP)
    expect(chat.messages).toEqual([message])
    expect(chat.malformed).toBe(1)
    expect(await store().listChat(GROUP)).toEqual({
      messages: [],
      reactions: [],
      nudges: [],
      malformed: 0,
    })
  })
})
