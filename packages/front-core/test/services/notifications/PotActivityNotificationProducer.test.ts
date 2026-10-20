import { describe, it, expect, afterEach } from "vitest"
import {
  AppNotificationStore,
  PotActivityNotificationProducer,
  PotStatusStore,
  type IStorageAdapter,
  type PotStatusSnapshot,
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
const POT = "0xPotEscrow"

function snapshot(overrides: Partial<PotStatusSnapshot> = {}): PotStatusSnapshot {
  return {
    fragment: "frag-1",
    name: "Ski trip",
    memberCount: 3,
    settled: false,
    expiresAt: String(Math.floor(NOW / 1000) + 3600),
    potTotal: "0",
    held: "0",
    contributions: [],
    pendingPayouts: [],
    seenAt: NOW,
    ...overrides,
  }
}

function build() {
  const notifications = new AppNotificationStore(new InMemoryStorage())
  const statuses = new PotStatusStore(new InMemoryStorage())
  const producer = new PotActivityNotificationProducer({
    notificationStore: notifications,
    statuses,
    myIndex: () => 0,
    who: (_s, i) => `@m${i}`,
    decimals: () => 6,
  })
  producer.start()
  return { notifications, statuses, producer }
}

afterEach(() => {
  PotActivityNotificationProducer.resetForTests()
  PotStatusStore.resetForTests()
})

describe("PotActivityNotificationProducer", () => {
  it("says nothing on a first read, then names another member's contribution, never mine", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot())
    await producer.flush()
    expect(notifications.list()).toEqual([])

    await statuses.put(
      POT,
      snapshot({
        contributions: [
          { memberIndex: 0, amount: "5000000" },
          { memberIndex: 2, amount: "12500000" },
        ],
      }),
    )
    await producer.flush()
    const rows = notifications.list()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.description).toBe("@m2 added $12.50 to Ski trip")
    expect(rows[0]!.target).toEqual({ type: "pot.activity", fragment: "frag-1" })

    // The same read again mints nothing; a top-up by the same member does.
    await statuses.put(POT, snapshot({ contributions: [{ memberIndex: 2, amount: "12500000" }] }))
    await statuses.put(
      POT,
      snapshot({
        contributions: [
          { memberIndex: 2, amount: "12500000" },
          { memberIndex: 2, amount: "1000000" },
        ],
      }),
    )
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual([
      "@m2 added $12.50 to Ski trip",
      "@m2 added $1 to Ski trip",
    ])
  })

  it("announces an add as soon as it is seen, before any credit", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot({ added: ["0", "0", "0"] }))
    await statuses.put(POT, snapshot({ added: ["0", "0", "4000000"] }))
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["@m2 added $4 to Ski trip"])
  })

  it("asks for a tap when payouts wait, and names the refund date passing", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot({ contributions: [{ memberIndex: 0, amount: "3000000" }] }))
    await statuses.put(
      POT,
      snapshot({ settled: true, pendingPayouts: [{ memberIndex: 0, amount: "7250000" }] }),
    )
    await producer.flush()
    expect(notifications.list().map((r) => [r.title, r.description])).toEqual([
      ["Pot paid out", "Payouts are waiting. Tap to send them"],
    ])

    const other = "0xOtherPot"
    const expiresAt = String(Math.floor(NOW / 1000) + 60)
    await statuses.put(other, snapshot({ fragment: "frag-2", name: "Dinner", expiresAt }))
    await statuses.put(
      other,
      snapshot({
        fragment: "frag-2",
        name: "Dinner",
        expiresAt,
        contributions: [{ memberIndex: 0, amount: "2000000" }],
        seenAt: NOW + 120_000,
      }),
    )
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toContain(
      "Tap Refund everyone to get your $2 back from Dinner",
    )
  })

  it("names what the slot gives back past the refund date, net of approved payments", async () => {
    const { notifications, statuses, producer } = build()
    const expiresAt = String(Math.floor(NOW / 1000) + 60)
    await statuses.put(POT, snapshot({ name: "Dinner", expiresAt }))
    await statuses.put(
      POT,
      snapshot({
        name: "Dinner",
        expiresAt,
        contributions: [{ memberIndex: 0, amount: "2000000" }],
        slots: ["1500000", "0", "0"],
        seenAt: NOW + 120_000,
      }),
    )
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toContain(
      "Tap Refund everyone to get your $1.50 back from Dinner",
    )
  })

  it("rounds an uneven share to the cent", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot())
    await statuses.put(POT, snapshot({ contributions: [{ memberIndex: 1, amount: "1333333" }] }))
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["@m1 added $1.33 to Ski trip"])
  })

  it("names a refund, and never calls a pot with no refund date past it", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot({ expiresAt: "0" }))
    await statuses.put(POT, snapshot({ expiresAt: "0", contributions: [] }))
    await producer.flush()
    expect(notifications.list()).toEqual([])

    await statuses.put(POT, snapshot({ expiresAt: "0", settled: true, ended: "refunded" }))
    await producer.flush()
    expect(notifications.list().map((r) => [r.title, r.description])).toEqual([
      ["Pot refunded", "Ski trip refunded everyone"],
    ])
  })
})
