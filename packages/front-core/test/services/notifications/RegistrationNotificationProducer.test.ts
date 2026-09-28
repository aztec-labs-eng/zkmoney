import { describe, it, expect, beforeEach } from "vitest"

import {
  AppNotificationStore,
  RegistrationNotificationProducer,
  registrationStage,
  type IStorageAdapter,
  type PendingRegistrationRecord,
  type SIPADepositPhase,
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

const L2 = `0x${"cd".repeat(32)}` as const
const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const SIPA = "0x00000000000000000000000000000000000000c3"

function record(over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord {
  return {
    account: ACCOUNT,
    tag: "alice",
    nameHash: `0x${"77".repeat(32)}`,
    l2Address: L2,
    l1ChainId: 11155111,
    sipaAddress: SIPA,
    depositToken: `0x${"bb".repeat(20)}`,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: 1_700_000_000_000,
    ...over,
  }
}

function harness() {
  const notificationStore = new AppNotificationStore(new InMemoryStorage())
  let records: PendingRegistrationRecord[] = []
  let sipaPhase: SIPADepositPhase | undefined
  const listeners: Array<() => void> = []
  const producer = RegistrationNotificationProducer.getOrCreate({
    notificationStore,
    pendingStore: {
      list: () => records,
      onListChanged: (fn: () => void) => {
        listeners.push(fn)
        return () => {}
      },
    } as never,
    sipaStore: {
      get: () => (sipaPhase ? ({ phase: sipaPhase } as never) : null),
      onListChanged: (fn: () => void) => {
        listeners.push(fn)
        return () => {}
      },
    } as never,
    currentAccount: () => L2,
  })
  const set = async (r: PendingRegistrationRecord | null, phase?: SIPADepositPhase) => {
    records = r ? [r] : []
    sipaPhase = phase
    for (const fn of listeners) fn()
    await producer.flush()
  }
  return { notificationStore, producer, set }
}

describe("registrationStage", () => {
  it("stays silent until funds are seen", () => {
    expect(registrationStage(record())).toBeNull()
    expect(registrationStage(record(), "broadcast")).toBeNull()
  })
  it("reads the furthest stage the record and rail phase show", () => {
    expect(registrationStage(record({ fundedAt: 1 }))).toBe("received")
    expect(registrationStage(record({ fundedAt: 1 }), "sweeping")).toBe("sweeping")
    expect(registrationStage(record({ fundedAt: 1, sweptAt: 2 }), "sweeping")).toBe("claiming")
    expect(registrationStage(record({ fundedAt: 1, sweptAt: 2 }), "pendingClaim")).toBe("crediting")
    expect(registrationStage(record({ phase: "confirmed" }))).toBe("registered")
    expect(registrationStage(record({ phase: "failed_taken" }))).toBe("failed")
  })
})

describe("RegistrationNotificationProducer", () => {
  beforeEach(() => {
    RegistrationNotificationProducer.resetForTests()
  })

  it("stays quiet while the deposit is still owed", async () => {
    const h = harness()
    h.producer.start()
    await h.producer.flush()
    await h.set(record())
    expect(h.notificationStore.list()).toHaveLength(0)
  })

  it("carries one live row through the in-flight stages, then settles at registered", async () => {
    const h = harness()
    h.producer.start()

    await h.set(record({ fundedAt: 1 }))
    let live = h.notificationStore.list()
    expect(live).toHaveLength(1)
    expect(live[0].id).toBe(`registration:${ACCOUNT}:live`)
    expect(live[0].title).toBe("Deposit received")
    expect(live[0].pending).toBe(true)

    await h.set(record({ fundedAt: 1, sweptAt: 2 }), "pendingClaim")
    live = h.notificationStore.list()
    // Same row, updated in place — no second entry minted.
    expect(live).toHaveLength(1)
    expect(live[0].title).toBe("Crediting your balance")
    expect(live[0].pending).toBe(true)

    await h.set(record({ fundedAt: 1, sweptAt: 2, phase: "confirmed", endTime: 3 }))
    const entries = h.notificationStore.list()
    const registered = entries.find((e) => e.id === `registration:${ACCOUNT}`)
    expect(registered).toBeDefined()
    expect(registered!.title).toBe("@alice is registered")
    expect(registered!.severity).toBe("success")
    expect(registered!.pending).toBeFalsy()
    // The live row is retired, so the bell shows only the settled outcome.
    expect(entries.some((e) => e.id === `registration:${ACCOUNT}:live` && !e.dismissedAt)).toBe(
      false,
    )
  })

  it("only carries the active wallet's registration", async () => {
    const h = harness()
    h.producer.start()
    await h.set(record({ l2Address: `0x${"ee".repeat(32)}`, fundedAt: 1 }))
    expect(h.notificationStore.list()).toHaveLength(0)
  })
})
