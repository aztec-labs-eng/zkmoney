import { describe, it, expect, afterEach } from "vitest"
import {
  AppNotificationStore,
  PotActivityNotificationProducer,
  PotStatusStore,
  emptyPotStatusSnapshot,
  type IStorageAdapter,
  type PotActivityNotificationProducerOptions,
  type PotSignatureRow,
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

function build(extra: Partial<PotActivityNotificationProducerOptions> = {}) {
  const notifications = new AppNotificationStore(new InMemoryStorage())
  const statuses = new PotStatusStore(new InMemoryStorage())
  const producer = new PotActivityNotificationProducer({
    notificationStore: notifications,
    statuses,
    myIndex: () => 0,
    who: (_s, i) => `@m${i}`,
    decimals: () => 6,
    ...extra,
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

  it("announces an add once when a read dips between its credit and its landing", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot({ added: ["0", "0", "0"] }))
    await statuses.put(POT, snapshot({ added: ["0", "0", "4000000"] }))
    await statuses.put(POT, snapshot({ added: ["0", "0", "0"] }))
    await statuses.put(POT, snapshot({ added: ["0", "0", "4000001"] }))
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["@m2 added $4 to Ski trip"])
  })

  it("lets a run lower a member's share, and announces an add after it", async () => {
    const { notifications, statuses, producer } = build()
    await statuses.put(POT, snapshot({ added: ["0", "0", "4000000"], approvedActions: 0 }))
    await statuses.put(POT, snapshot({ added: ["0", "0", "1000000"], approvedActions: 1 }))
    await statuses.put(POT, snapshot({ added: ["0", "0", "3000000"], approvedActions: 1 }))
    await producer.flush()
    expect(await statuses.get(POT)).toMatchObject({ added: ["0", "0", "3000000"] })
    expect(notifications.list().map((r) => r.description)).toEqual(["@m2 added $2 to Ski trip"])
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
      ["Pot paid out", "Ski trip paid out. Tap to send the payouts"],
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

  it("names an add that landed before this device first read a pot it was just given", async () => {
    const { notifications, statuses, producer } = build()
    const seeded = emptyPotStatusSnapshot({ fragment: "frag-1", name: "Ski trip" }, 3, NOW)
    expect(await statuses.seed(POT, seeded)).toBe(true)
    // A pot already read is never seeded over.
    expect(await statuses.seed(POT, seeded)).toBe(false)
    const first = snapshot({ added: ["0", "5000000", "0"], seenAt: NOW + 60_000 })
    await statuses.put(POT, first)
    await statuses.put(POT, { ...first, seenAt: NOW + 120_000 })
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["@m1 added $5 to Ski trip"])
  })

  it("names a saving pot's amounts in the pot's own money", async () => {
    // Shares worth 1.1 DAI each.
    const { notifications, statuses, producer } = build({
      money: async () => (shares) => `$${(Number(shares * 11n) / 10 / 1e6).toFixed(2)}`,
    })
    await statuses.put(POT, snapshot({ added: ["0", "0", "0"] }))
    await statuses.put(POT, snapshot({ added: ["0", "10000000", "0"], seenAt: NOW + 60_000 }))
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["@m1 added $11.00 to Ski trip"])
  })
})

describe("PotActivityNotificationProducer runs", () => {
  const pay = (hash: string, amount: string): PotSignatureRow => ({
    proposalHash: hash,
    proposal: {
      action: "pay",
      salt: "0x" + "11".repeat(32),
      validUntil: 1_790_000_000,
      legs: [{ to: "0x" + "22".repeat(32), amountAtomic: amount }],
      shares: ["0", "0", "0"],
      debits: [amount, "0", "0"],
    },
    memberIndex: 1,
    pubkey: "0xpub",
    signature: "0xsig",
    receivedAt: NOW,
  })
  const before = snapshot({ potTotal: "900000000", approvedActions: 0, ran: [] })
  const after = snapshot({
    potTotal: "300000000",
    approvedActions: 1,
    ran: ["0xpay"],
    seenAt: NOW + 60_000,
  })

  it("tells the other members a payment ran, with what it paid", async () => {
    const { notifications, statuses, producer } = build({
      proposals: async () => [pay("0xPAY", "600000000")],
    })
    await statuses.put(POT, before)
    await statuses.put(POT, after)
    await statuses.put(POT, { ...after, seenAt: NOW + 120_000 })
    await producer.flush()
    expect(notifications.list().map((r) => [r.title, r.description])).toEqual([
      ["Payment sent", "Ski trip paid $600"],
    ])
  })

  it("leaves a payment to the viewer to the bell entry made as it lands", async () => {
    const { notifications, statuses, producer } = build({
      proposals: async () => [pay("0xpay", "600000000")],
      paysMe: () => true,
    })
    await statuses.put(POT, before)
    await statuses.put(POT, after)
    await producer.flush()
    expect(notifications.list().filter((r) => r.title === "Payment sent")).toEqual([])
  })

  it("says it in the pot's words when it can", async () => {
    const { notifications, statuses, producer } = build({
      proposals: async () => [pay("0xpay", "600000000")],
      describe: () => "paid @maya $600",
    })
    await statuses.put(POT, before)
    await statuses.put(POT, after)
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["Ski trip paid @maya $600"])
  })

  it("stays quiet on the device that ran it", async () => {
    const { notifications, statuses, producer } = build({
      proposals: async () => [pay("0xpay", "600000000")],
      ranHere: (pot, since) => pot === POT.toLowerCase() && since === NOW,
    })
    await statuses.put(POT, before)
    await statuses.put(POT, after)
    await producer.flush()
    expect(notifications.list()).toEqual([])
  })

  it("says a payment went out when it does not know which", async () => {
    const { notifications, statuses, producer } = build({ proposals: async () => [] })
    await statuses.put(POT, before)
    await statuses.put(POT, after)
    await producer.flush()
    expect(notifications.list().map((r) => r.description)).toEqual(["Ski trip sent a payment"])
  })

  it("says nothing for a run against a read that never counted them", async () => {
    const { notifications, statuses, producer } = build({
      proposals: async () => [pay("0xpay", "600000000")],
    })
    await statuses.put(POT, snapshot({ potTotal: "900000000" }))
    await statuses.put(POT, after)
    await producer.flush()
    expect(notifications.list()).toEqual([])
  })

  it("names what a payout paid", async () => {
    const close: PotSignatureRow = {
      ...pay("0xclose", "0"),
      proposal: {
        ...pay("0xclose", "0").proposal,
        action: "close",
        legs: [],
        shares: ["400000000", "500000000", "0"],
      },
    }
    const { notifications, statuses, producer } = build({ proposals: async () => [close] })
    await statuses.put(POT, before)
    await statuses.put(POT, {
      ...before,
      settled: true,
      ended: "closed",
      ran: ["0xclose"],
      seenAt: NOW + 60_000,
    })
    await producer.flush()
    expect(notifications.list().map((r) => [r.title, r.description])).toEqual([
      ["Pot paid out", "Ski trip paid out $900"],
    ])
  })
})
