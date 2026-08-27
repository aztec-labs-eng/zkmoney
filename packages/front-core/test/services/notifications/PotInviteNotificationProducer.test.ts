import { describe, it, expect, afterEach } from "vitest"

import {
  AppNotificationStore,
  PotInviteNotificationProducer,
  type IStorageAdapter,
  type PaymentRequest,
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
const DRAFT = "1699999999999-abc123"

function row(overrides: Partial<PaymentRequest> & Pick<PaymentRequest, "id">): PaymentRequest {
  return {
    contactTag: "alice",
    amount: 0,
    asset: "DAI",
    direction: "incoming",
    status: "pending",
    createdAt: NOW - 60_000,
    invite: "split-pot",
    potKind: "pot",
    potName: "Ski trip",
    ...overrides,
  } as PaymentRequest
}

function build(rows: PaymentRequest[], myTag = "me") {
  let listeners: (() => void)[] = []
  const store = new AppNotificationStore(new InMemoryStorage())
  const requests = {
    list: async () => rows,
    subscribe: (listener: () => void) => {
      listeners.push(listener)
      return () => {
        listeners = listeners.filter((l) => l !== listener)
      }
    },
  }
  const producer = new PotInviteNotificationProducer({
    notificationStore: store,
    requests,
    myTag: () => myTag,
    now: () => NOW,
  })
  return { store, producer, notify: () => listeners.forEach((l) => l()) }
}

afterEach(() => {
  PotInviteNotificationProducer.resetForTests()
})

describe("PotInviteNotificationProducer", () => {
  it("mints for an incoming invite, naming the sender and the pot", async () => {
    const { store, producer } = build([row({ id: `pot-invite-${DRAFT}-me` })])
    producer.start()
    await producer.flush()
    producer.stop()

    const list = store.list()
    expect(list).toHaveLength(1)
    expect(list[0].title).toBe("Pot invite")
    expect(list[0].description).toBe("@alice invited you to Ski trip")
    expect(list[0].target).toEqual({ type: "pot.invite", requestId: `pot-invite-${DRAFT}-me` })
    expect(list[0].severity).toBe("info")
  })

  it("titles a group invite as a group", async () => {
    const { store, producer } = build([
      row({ id: `pot-invite-${DRAFT}-me`, potKind: "group", potName: "Flat bills" }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()[0].title).toBe("Group invite")
    expect(store.list()[0].description).toBe("@alice invited you to Flat bills")
  })

  it("stays silent when the viewer answers their own invite", async () => {
    // The invitee accepting flips their own incoming row. Their action, not somebody else's.
    const { store, producer } = build([
      row({ id: `pot-invite-${DRAFT}-me`, direction: "incoming", status: "accepted" }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()).toHaveLength(0)
  })

  it("mints when a member joins, and routes a group join at the group", async () => {
    const { store, producer } = build([
      row({
        id: `pot-invite-${DRAFT}-bob`,
        direction: "outgoing",
        status: "accepted",
        contactTag: "bob",
        potKind: "group",
        potName: "Flat bills",
      }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    const list = store.list()
    expect(list).toHaveLength(1)
    expect(list[0].description).toBe("@bob joined Flat bills")
    expect(list[0].target).toEqual({ type: "group.activity", groupId: DRAFT })
  })

  it("mints when a member declines", async () => {
    const { store, producer } = build([
      row({
        id: `pot-invite-${DRAFT}-bob`,
        direction: "outgoing",
        status: "declined",
        contactTag: "bob",
      }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()[0].description).toBe("@bob declined Ski trip")
    expect(store.list()[0].target).toEqual({ type: "pot.activity" })
  })

  it("never notifies the viewer about their own row", async () => {
    const { store, producer } = build([
      row({
        id: `pot-invite-${DRAFT}-me`,
        direction: "outgoing",
        status: "accepted",
        contactTag: "@ME",
      }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()).toHaveLength(0)
  })

  it("mints when the pot a member joined is created", async () => {
    const { store, producer } = build([
      row({
        id: `pot-link-${DRAFT}`,
        direction: "incoming",
        invite: undefined,
        link: "https://zk.money/link#frag-1",
      }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()[0].title).toBe("Pot ready")
    expect(store.list()[0].description).toBe("@alice created Ski trip")
    expect(store.list()[0].target).toEqual({ type: "pot.activity", fragment: "frag-1" })
  })

  it("dedups on replay — a re-sync cannot mint a second row", async () => {
    const { store, producer, notify } = build([row({ id: `pot-invite-${DRAFT}-me` })])
    producer.start()
    await producer.flush()
    notify()
    notify()
    await producer.flush()
    producer.stop()

    expect(store.list()).toHaveLength(1)
  })

  it("picks up an invite that landed while the app was closed", async () => {
    // Seeded before start(): the first drain is the reconciliation pass.
    const { store, producer } = build([
      row({ id: `pot-invite-${DRAFT}-me`, createdAt: NOW - 3 * 24 * 60 * 60 * 1000 }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()).toHaveLength(1)
  })

  it("ignores rows older than the activity window", async () => {
    const { store, producer } = build([
      row({ id: `pot-invite-${DRAFT}-me`, createdAt: NOW - 8 * 24 * 60 * 60 * 1000 }),
    ])
    producer.start()
    await producer.flush()
    producer.stop()

    expect(store.list()).toHaveLength(0)
  })

  it("summarises a backlog of joins instead of a wall of rows", async () => {
    const joins = ["bob", "carol", "dave", "erin", "frank"].map((tag) =>
      row({
        id: `pot-invite-${DRAFT}-${tag}`,
        direction: "outgoing",
        status: "accepted",
        contactTag: tag,
      }),
    )
    const { store, producer } = build(joins)
    producer.start()
    await producer.flush()
    producer.stop()

    const list = store.list()
    expect(list).toHaveLength(1)
    expect(list[0].description).toBe("5 members joined Ski trip")
  })

  it("notifies the next join on its own after a summary", async () => {
    const rows = ["bob", "carol", "dave", "erin", "frank"].map((tag) =>
      row({
        id: `pot-invite-${DRAFT}-${tag}`,
        direction: "outgoing",
        status: "accepted",
        contactTag: tag,
      }),
    )
    const { store, producer, notify } = build(rows)
    producer.start()
    await producer.flush()

    rows.push(
      row({
        id: `pot-invite-${DRAFT}-grace`,
        direction: "outgoing",
        status: "accepted",
        contactTag: "grace",
      }),
    )
    notify()
    await producer.flush()
    producer.stop()

    const list = store.list()
    expect(list).toHaveLength(2)
    expect(list.some((e) => e.description === "@grace joined Ski trip")).toBe(true)
  })
})
