import { describe, it, expect, afterEach } from "vitest"

import {
  AppNotificationStore,
  GroupLedgerNotificationProducer,
  type GroupChatView,
  type GroupExpense,
  type GroupLedgerView,
  type GroupPot,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type IStorageAdapter,
} from "../../../src/index.js"

class InMemoryStorage implements IStorageAdapter {
  store = new Map<string, string>()
  async getItem(key: string) {
    return this.store.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.store.set(key, value)
  }
  async removeItem(key: string) {
    this.store.delete(key)
  }
  async clear() {
    this.store.clear()
  }
}

const NOW = 1_700_000_000_000
const GROUP = "1699999999999-abc123"
const DECIMALS = 6
const $ = (whole: number) => BigInt(whole) * 10n ** BigInt(DECIMALS)

function expense(overrides: Partial<GroupExpense> & Pick<GroupExpense, "id">): GroupExpense {
  return {
    groupId: GROUP,
    payerTag: "bob",
    description: "Dinner",
    amount: $(60),
    between: ["me", "bob"],
    splitKind: "equal",
    recordedAt: NOW - 60_000,
    recordedBy: "bob",
    signature: "0xsig",
    ...overrides,
  }
}

function emptyView(): GroupLedgerView {
  return { expenses: [], voided: [], voids: [], rounds: [], settled: [], malformed: 0 }
}

function build(
  view: Partial<GroupLedgerView>,
  myTag = "me",
  name: string | null = "Ski trip",
  chat: Partial<GroupChatView> = {},
  pots: GroupPot[] = [],
) {
  let listeners: ((groupId: string) => void)[] = []
  const store = new AppNotificationStore(new InMemoryStorage())
  const ledger = {
    list: async () => ({ ...emptyView(), ...view }),
    listChat: async () => ({ messages: [], reactions: [], nudges: [], malformed: 0, ...chat }),
    listPots: async () => pots,
    subscribe: (listener: (groupId: string) => void) => {
      listeners.push(listener)
      return () => {
        listeners = listeners.filter((l) => l !== listener)
      }
    },
  }
  const producer = new GroupLedgerNotificationProducer({
    notificationStore: store,
    ledger,
    groups: async () => [{ groupId: GROUP, ...(name ? { name } : {}) }],
    myTag: () => myTag,
    decimals: () => DECIMALS,
    now: () => NOW,
  })
  return { store, producer, notify: () => listeners.forEach((l) => l(GROUP.toLowerCase())) }
}

async function run(setup: ReturnType<typeof build>) {
  setup.producer.start()
  await setup.producer.flush()
  setup.producer.stop()
  return setup.store.list()
}

afterEach(() => {
  GroupLedgerNotificationProducer.resetForTests()
})

describe("GroupLedgerNotificationProducer", () => {
  it("mints when another member starts a pot in the group", async () => {
    const pot = (by: string): GroupPot => ({
      groupId: GROUP,
      potFragment: `frag-${by}`,
      name: "Flights",
      by,
      startedAt: NOW - 1_000,
      signature: "0xsig",
    })
    const list = await run(build({}, "me", "Ski trip", {}, [pot("bob"), pot("me")]))

    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Pot started")
    expect(list[0].description).toBe("@bob started Flights in Ski trip")
    expect(list[0].target).toEqual({ type: "pot.activity", fragment: "frag-bob" })
  })

  it("mints for a cost another member recorded", async () => {
    const list = await run(build({ expenses: [expense({ id: "e1" })] }))

    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Cost added")
    expect(list[0].description).toBe("@bob added $60 to Ski trip")
    expect(list[0].target).toEqual({ type: "group.activity", groupId: GROUP })
    expect(list[0].severity).toBe("info")
  })

  it("names a cost in cents, grouped", async () => {
    const amount = 1_234_567_891n // $1,234.567891
    const list = await run(build({ expenses: [expense({ id: "e1", amount })] }))
    expect(list[0].description).toBe("@bob added $1,234.57 to Ski trip")
  })

  it("stays silent for the viewer's own cost", async () => {
    const list = await run(build({ expenses: [expense({ id: "e1", recordedBy: "@ME" })] }))
    expect(list).toHaveLength(0)
  })

  it("mints when another member retracts a cost", async () => {
    const voided = expense({ id: "e1", amount: $(20) })
    const list = await run(
      build({
        voided: [voided],
        voids: [
          { groupId: GROUP, expenseId: "e1", recordedBy: "bob", signature: "0xv", voidedAt: NOW },
        ],
      }),
    )

    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Cost removed")
    expect(list[0].description).toBe("@bob removed $20 from Ski trip")
  })

  it("stays silent when the viewer retracts their own cost", async () => {
    const voided = expense({ id: "e1", recordedBy: "me" })
    const list = await run(
      build({
        voided: [voided],
        voids: [
          { groupId: GROUP, expenseId: "e1", recordedBy: "me", signature: "0xv", voidedAt: NOW },
        ],
      }),
    )
    expect(list).toHaveLength(0)
  })

  it("mints one notification for a round however many of its edges touch the viewer", async () => {
    const round: GroupSettlementRound = {
      groupId: GROUP,
      round: "r1",
      edges: [
        { fromTag: "me", toTag: "alice", amount: $(15) },
        { fromTag: "me", toTag: "carol", amount: $(5) },
        { fromTag: "bob", toTag: "me", amount: $(4) },
      ],
      proposedBy: "alice",
      proposedAt: NOW - 30_000,
      signature: "0xr",
    }
    const list = await run(build({ rounds: [round] }))

    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Settle up")
    expect(list[0].description).toBe("You owe $20 across 2 payments in Ski trip")
  })

  it("names the counterparty when the viewer owes exactly one member", async () => {
    const round: GroupSettlementRound = {
      groupId: GROUP,
      round: "r1",
      edges: [{ fromTag: "me", toTag: "alice", amount: $(15) }],
      proposedBy: "alice",
      proposedAt: NOW - 30_000,
      signature: "0xr",
    }
    expect((await run(build({ rounds: [round] })))[0].description).toBe(
      "You owe @alice $15 in Ski trip",
    )
  })

  it("stays silent for a round the viewer proposed, and for one that does not touch them", async () => {
    const mine: GroupSettlementRound = {
      groupId: GROUP,
      round: "r1",
      edges: [{ fromTag: "bob", toTag: "me", amount: $(9) }],
      proposedBy: "@Me",
      proposedAt: NOW,
      signature: "0xr",
    }
    const elsewhere: GroupSettlementRound = {
      groupId: GROUP,
      round: "r2",
      edges: [{ fromTag: "bob", toTag: "alice", amount: $(9) }],
      proposedBy: "alice",
      proposedAt: NOW,
      signature: "0xr",
    }
    expect(await run(build({ rounds: [mine, elsewhere] }))).toHaveLength(0)
  })

  it("mints a success when a settlement edge is paid to the viewer", async () => {
    const edge: GroupSettledEdge = {
      groupId: GROUP,
      fromTag: "bob",
      toTag: "me",
      amount: $(50),
      txHash: "0xtx",
      round: "r1",
      settledAt: NOW - 1000,
    }
    const list = await run(build({ settled: [edge] }))

    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Payment received")
    expect(list[0].description).toBe("@bob paid you $50 in Ski trip")
    expect(list[0].severity).toBe("success")
  })

  it("stays silent for a settlement the viewer paid, and for one between other members", async () => {
    const paidByMe: GroupSettledEdge = {
      groupId: GROUP,
      fromTag: "me",
      toTag: "alice",
      amount: $(15),
      txHash: "0xa",
      round: "r1",
      settledAt: NOW,
    }
    const elsewhere: GroupSettledEdge = {
      groupId: GROUP,
      fromTag: "bob",
      toTag: "alice",
      amount: $(7),
      txHash: "0xb",
      round: "r1",
      settledAt: NOW,
    }
    expect(await run(build({ settled: [paidByMe, elsewhere] }))).toHaveLength(0)
  })

  it("dedups across re-ingests — the ledger re-reads on every sync", async () => {
    const setup = build({ expenses: [expense({ id: "e1" })] })
    setup.producer.start()
    await setup.producer.flush()
    setup.notify()
    setup.notify()
    setup.notify()
    await setup.producer.flush()
    setup.producer.stop()

    expect(setup.store.list()).toHaveLength(1)
  })

  it("picks up a cost that landed while the app was closed", async () => {
    const list = await run(
      build({ expenses: [expense({ id: "e1", recordedAt: NOW - 3 * 24 * 60 * 60 * 1000 })] }),
    )
    expect(list).toHaveLength(1)
  })

  it("ignores ledger rows older than the activity window", async () => {
    const list = await run(
      build({ expenses: [expense({ id: "e1", recordedAt: NOW - 8 * 24 * 60 * 60 * 1000 })] }),
    )
    expect(list).toHaveLength(0)
  })

  it("summarises a freshly synced backlog instead of a wall of rows", async () => {
    const backlog = Array.from({ length: 25 }, (_, i) =>
      expense({ id: `e${i}`, recordedAt: NOW - i * 1000 }),
    )
    const list = await run(build({ expenses: backlog }))

    expect(list).toHaveLength(1)
    expect(list[0].description).toBe("25 new costs in Ski trip")
  })

  it("falls back to a generic name for an unnamed group", async () => {
    const list = await run(build({ expenses: [expense({ id: "e1" })] }, "me", null))
    expect(list[0].description).toBe("@bob added $60 to your group")
  })

  it("stays silent while the viewer's own tag is unknown", async () => {
    const list = await run(build({ expenses: [expense({ id: "e1" })] }, ""))
    expect(list).toHaveLength(0)
  })
})

describe("GroupLedgerNotificationProducer chat", () => {
  const message = (id: string, sentBy: string, text = "Booked the cabin") => ({
    groupId: GROUP,
    id,
    text,
    sentBy,
    sentAt: NOW - 1000,
    signature: "0xsig",
  })

  it("mints for another member's message and not for the viewer's own", async () => {
    const list = await run(
      build({}, "me", "Ski trip", { messages: [message("m1", "bob"), message("m2", "@Me")] }),
    )
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      title: "Ski trip",
      description: "@bob: Booked the cabin",
      target: { type: "group.activity", groupId: GROUP },
    })
  })

  it("does not mint twice when the same message is re-read", async () => {
    const setup = build({}, "me", "Ski trip", { messages: [message("m1", "bob")] })
    setup.producer.start()
    await setup.producer.flush()
    setup.notify()
    await setup.producer.flush()
    setup.producer.stop()
    expect(await setup.store.list()).toHaveLength(1)
  })

  it("mints a nudge only for the member nudged", async () => {
    const nudge = (id: string, toTag: string, amount?: bigint) => ({
      groupId: GROUP,
      id,
      fromTag: "bob",
      toTag,
      ...(amount !== undefined ? { amount } : {}),
      nudgedAt: NOW - 1000,
      signature: "0xsig",
    })
    const list = await run(
      build({}, "me", "Ski trip", {
        nudges: [nudge("n1", "me", $(20)), nudge("n2", "carol"), nudge("n3", "me")],
      }),
    )
    expect(list.map((n) => n.description).sort()).toEqual([
      "@bob asked you to settle $20 in Ski trip",
      "@bob asked you to settle up in Ski trip",
    ])
  })
})
