import { afterEach, describe, it, expect, beforeEach, vi } from "vitest"

import {
  AppNotificationStore,
  RegistrationNotificationProducer,
  registrationStage,
  STUCK_SWEEP_MS,
  type IStorageAdapter,
  type PendingRegistrationRecord,
  type SIPADepositRecord,
  type SipaProcessingSource,
  type SipaProcessingState,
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
const NAME_HASH = `0x${"77".repeat(32)}` as const

function record(over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord {
  return {
    account: ACCOUNT,
    tag: "alice",
    nameHash: NAME_HASH,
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

/** A rail deposit; funded (nonzero amount) unless overridden. */
const dep = (over: Partial<SIPADepositRecord>): SIPADepositRecord =>
  ({ phase: "broadcast", amount: "5", ...over } as SIPADepositRecord)

/** A burn to the registration's address in the given withdrawal phase. */
const burn = (phase: string, recipient = SIPA) => ({ recipient, phase })

type Burn = { recipient: string; phase: string }

function harness(processing?: SipaProcessingSource) {
  const notificationStore = new AppNotificationStore(new InMemoryStorage())
  let records: PendingRegistrationRecord[] = []
  let deposit: SIPADepositRecord | null = null
  let burns: Burn[] = []
  const listeners: Array<() => void> = []
  const subscribe = (fn: () => void) => {
    listeners.push(fn)
    return () => {}
  }
  const producer = RegistrationNotificationProducer.getOrCreate({
    notificationStore,
    pendingStore: { list: () => records, onListChanged: subscribe } as never,
    sipaStore: { get: () => deposit, onListChanged: subscribe } as never,
    withdrawalStore: { list: () => burns, onListChanged: subscribe } as never,
    currentAccount: () => L2,
    processing,
  })
  const set = async (
    r: PendingRegistrationRecord | null,
    over?: Partial<SIPADepositRecord>,
    burning: Burn[] = [],
  ) => {
    records = r ? [r] : []
    deposit = over ? dep(over) : null
    burns = burning
    for (const fn of listeners) fn()
    await producer.flush()
  }
  return { notificationStore, producer, set }
}

describe("registrationStage", () => {
  it("stays silent until funds are seen", () => {
    expect(registrationStage(record())).toBeNull()
    expect(registrationStage(record(), dep({ phase: "broadcast", amount: "0" }))).toBeNull()
  })
  it("does not read a refunded or failed deposit as received", () => {
    // The funds have left the address; the bell must not suggest the claim is progressing.
    expect(registrationStage(record(), dep({ phase: "recovered" }))).toBeNull()
    expect(registrationStage(record(), dep({ phase: "failed" }))).toBeNull()
  })
  it("reads funds from the rail before the record's own detection stamps them", () => {
    expect(registrationStage(record(), dep({ phase: "funded" }))).toBe("received")
    // A registration rail can still read "broadcast" with a nonzero amount — still received.
    expect(registrationStage(record(), dep({ phase: "broadcast", amount: "5" }))).toBe("received")
  })
  it("reads a ticket signup's burn to the address as funding until the funds are seen", () => {
    expect(registrationStage(record(), null, [burn("finalizing_l1")])).toBe("funding")
    expect(registrationStage(record(), null, [burn("submitting")])).toBe("funding")
    // A burn that failed or was reclaimed funds nothing; one to another address is not this claim's.
    expect(registrationStage(record(), null, [burn("failed")])).toBeNull()
    expect(registrationStage(record(), null, [burn("recovered")])).toBeNull()
    expect(registrationStage(record(), null, [burn("done", `0x${"ee".repeat(20)}`)])).toBeNull()
    // Once the rail sees the funds, received outranks the burn.
    expect(registrationStage(record(), dep({ phase: "funded" }), [burn("done")])).toBe("received")
  })
  it("reads the furthest stage the record and rail show", () => {
    expect(registrationStage(record({ fundedAt: 1 }))).toBe("received")
    expect(registrationStage(record({ fundedAt: 1 }), dep({ phase: "sweeping" }))).toBe("sweeping")
    expect(registrationStage(record({ fundedAt: 1, sweptAt: 2 }), dep({ phase: "sweeping" }))).toBe(
      "claiming",
    )
    expect(
      registrationStage(record({ fundedAt: 1, sweptAt: 2 }), dep({ phase: "pendingClaim" })),
    ).toBe("crediting")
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

  it("shows the funding burn as the registration's own progress, not a withdrawal", async () => {
    const h = harness()
    h.producer.start()
    await h.set(record(), undefined, [burn("finalizing_l1")])
    const live = h.notificationStore.list()
    expect(live).toHaveLength(1)
    expect(live[0].producer).toBe("registration")
    expect(live[0].title).toBe("Claiming your tag")
    expect(live[0].pending).toBe(true)
  })

  it("drops the funding row once its burn is cancelled or fails", async () => {
    const h = harness()
    h.producer.start()
    const open = () => h.notificationStore.list().filter((n) => !n.dismissedAt)
    await h.set(record(), undefined, [burn("submitting")])
    expect(open().map((n) => n.title)).toEqual(["Claiming your tag"])

    // A cancelled passkey removes the burn's record.
    await h.set(record(), undefined, [])
    expect(open()).toHaveLength(0)

    // A refused batch fails it.
    await h.set(record(), undefined, [burn("submitting")])
    expect(open().map((n) => n.title)).toEqual(["Claiming your tag"])
    await h.set(record(), undefined, [burn("failed")])
    expect(open()).toHaveLength(0)
  })

  it("shows the live row from the rail before the record's own detection catches up", async () => {
    const h = harness()
    h.producer.start()
    await h.set(record(), { phase: "funded" })
    const live = h.notificationStore.list()
    expect(live).toHaveLength(1)
    expect(live[0].title).toBe("Deposit received")
    expect(live[0].pending).toBe(true)
  })

  it("carries one live row through the in-flight stages, then settles at registered", async () => {
    const h = harness()
    h.producer.start()

    await h.set(record(), undefined, [burn("finalizing_l1")])
    let live = h.notificationStore.list()
    expect(live).toHaveLength(1)
    expect(live[0].id).toBe(`registration:${ACCOUNT}:${NAME_HASH}:live`)
    expect(live[0].title).toBe("Claiming your tag")

    await h.set(record({ fundedAt: 1 }), undefined, [burn("done")])
    live = h.notificationStore.list()
    // Same row, updated in place — no second entry minted.
    expect(live).toHaveLength(1)
    expect(live[0].title).toBe("Deposit received")
    expect(live[0].pending).toBe(true)
    expect(live[0].target).toEqual({ type: "registration.pending", tag: "alice" })

    await h.set(record({ fundedAt: 1, sweptAt: 2 }), { phase: "pendingClaim" })
    live = h.notificationStore.list()
    expect(live).toHaveLength(1)
    expect(live[0].title).toBe("Crediting your balance")
    expect(live[0].pending).toBe(true)

    await h.set(record({ fundedAt: 1, sweptAt: 2, phase: "confirmed", endTime: 3 }))
    const entries = h.notificationStore.list()
    const registered = entries.find((e) => e.id === `registration:${ACCOUNT}:${NAME_HASH}`)
    expect(registered).toBeDefined()
    expect(registered!.title).toBe("@alice is registered")
    expect(registered!.severity).toBe("success")
    expect(registered!.pending).toBeFalsy()
    // Nothing is left to claim: the settled row opens the deposit's detail, not the claim wizard.
    expect(registered!.target).toEqual({
      type: "bridge.txDetail",
      bridgeKind: "deposit",
      sourceId: SIPA,
    })
    // The live row is retired, so the bell shows only the settled outcome.
    expect(
      entries.some((e) => e.id === `registration:${ACCOUNT}:${NAME_HASH}:live` && !e.dismissedAt),
    ).toBe(false)
  })

  it("retargets a stored registered row that still leads to the claim, keeping its state", async () => {
    const h = harness()
    const id = `registration:${ACCOUNT}:${NAME_HASH}`
    // A success row written when the terminal still pointed at the claim wizard.
    await h.notificationStore.createIfAbsent({
      id,
      producer: "registration",
      domain: "registration",
      sourceId: SIPA,
      title: "@alice is registered",
      description: "Your tag is ready to use",
      timestampMs: 3,
      systemIcon: "checkmark.circle",
      severity: "success",
      target: { type: "registration.pending", tag: "alice" },
      read: true,
      readAt: 5,
    })
    await h.notificationStore.dismiss(id, 7)
    h.producer.start()
    await h.set(record({ fundedAt: 1, sweptAt: 2, phase: "confirmed", endTime: 3 }))
    const rows = h.notificationStore.list().filter((e) => e.id === id)
    expect(rows).toHaveLength(1)
    expect(rows[0].target).toEqual({
      type: "bridge.txDetail",
      bridgeKind: "deposit",
      sourceId: SIPA,
    })
    expect(rows[0]).toMatchObject({ read: true, readAt: 5, dismissedAt: 7 })
  })

  it("gives a second name on the same account its own terminal, not the first's", async () => {
    const h = harness()
    h.producer.start()
    // The first name loses the race and settles failed.
    await h.set(record({ phase: "failed_taken", endTime: 1 }))
    // A retry on a different name (same predicted account) registers.
    const bobHash = `0x${"88".repeat(32)}` as const
    await h.set(
      record({
        tag: "bob",
        nameHash: bobHash,
        fundedAt: 1,
        sweptAt: 2,
        phase: "confirmed",
        endTime: 3,
      }),
    )
    const entries = h.notificationStore.list()
    const success = entries.find((e) => e.id === `registration:${ACCOUNT}:${bobHash}`)
    expect(success?.title).toBe("@bob is registered")
    expect(success?.severity).toBe("success")
    // The earlier failure kept its own row rather than being adopted by the success.
    const failed = entries.find((e) => e.id === `registration:${ACCOUNT}:${NAME_HASH}`)
    expect(failed?.severity).toBe("error")
    // A failure still leads back to the claim.
    expect(failed?.target).toEqual({ type: "registration.pending", tag: "alice" })
  })

  describe("with the deposit's processing reason", () => {
    const blocked: SipaProcessingState = {
      reason: {
        kind: "capacity",
        requiredAtomic: 5n,
        availableAtomic: 1n,
        refill: { status: "unknown" },
        decimals: 18,
        observedAt: 1,
      },
      blocker: { kind: "capacity", observedAt: 1 },
    }
    let state: SipaProcessingState | undefined
    let notify = () => {}
    const source: SipaProcessingSource = {
      stateFor: () => state,
      subscribe: (listener) => {
        notify = listener
        return () => {}
      },
    }
    const live = `registration:${ACCOUNT}:${NAME_HASH}:live`

    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(1_800_000_000_000)
      state = undefined
    })
    afterEach(() => vi.useRealTimers())

    it("states a blocker on the one live row, and drops it once cleared", async () => {
      const h = harness(source)
      h.producer.start()
      state = blocked
      await h.set(record({ fundedAt: 1 }), { phase: "sweeping", startTime: Date.now() })
      expect(h.notificationStore.list()).toMatchObject([
        { id: live, title: "Deposit received", description: "Waiting for capacity", pending: true },
      ])

      state = { reason: { kind: "processing", availableAtomic: 9n, decimals: 18, observedAt: 2 } }
      notify()
      await h.producer.flush()
      expect(h.notificationStore.list()).toMatchObject([
        { id: live, title: "Sweeping deposit", description: "Moving your funds into the pool" },
      ])
    })

    it("keeps the stage copy with no processing source, or no reason to state yet", async () => {
      const plain = harness()
      plain.producer.start()
      await plain.set(record({ fundedAt: 1 }), { phase: "sweeping", startTime: Date.now() })
      expect(plain.notificationStore.list()).toMatchObject([
        { title: "Sweeping deposit", description: "Moving your funds into the pool" },
      ])

      RegistrationNotificationProducer.resetForTests()
      const fresh = harness(source)
      fresh.producer.start()
      state = { reason: { kind: "checking" } }
      await fresh.set(record({ fundedAt: 1 }), { phase: "broadcast", startTime: Date.now() })
      expect(fresh.notificationStore.list()).toMatchObject([
        { title: "Deposit received", description: "Securing @alice" },
      ])
    })

    it("states a waiting reason once the stuck clock runs out, with no store change", async () => {
      const h = harness(source)
      h.producer.start()
      state = { reason: { kind: "unavailable", cause: "capacity-unread" } }
      await h.set(record({ fundedAt: 1 }), { phase: "sweeping", startTime: Date.now() })
      expect(h.notificationStore.list()[0].description).toBe("Moving your funds into the pool")

      await vi.advanceTimersByTimeAsync(STUCK_SWEEP_MS)
      await h.producer.flush()
      expect(h.notificationStore.list()).toMatchObject([
        { id: live, title: "Deposit received", description: "Reason unavailable" },
      ])
    })

    it("arms no wake from a pass queued before stop(), so nothing writes after it", async () => {
      const h = harness(source)
      state = { reason: { kind: "unavailable", cause: "capacity-unread" } }
      await h.set(record({ fundedAt: 1 }), { phase: "sweeping", startTime: Date.now() })
      h.producer.start()
      h.producer.stop()
      await h.producer.flush()
      expect(vi.getTimerCount()).toBe(0)
      const row = h.notificationStore.list()[0]
      await vi.advanceTimersByTimeAsync(STUCK_SWEEP_MS)
      expect(h.notificationStore.list()).toEqual([row])
    })

    it("leaves no wake once the registration moves past the sweep", async () => {
      const h = harness(source)
      h.producer.start()
      state = { reason: { kind: "unavailable", cause: "capacity-unread" } }
      await h.set(record({ fundedAt: 1 }), { phase: "sweeping", startTime: Date.now() })
      expect(vi.getTimerCount()).toBe(1)
      await h.set(record({ fundedAt: 1, sweptAt: 2 }), { phase: "sweeping", startTime: Date.now() })
      expect(vi.getTimerCount()).toBe(0)
    })

    it("names no reason once the sweep that registers the name is known", async () => {
      const h = harness(source)
      h.producer.start()
      state = blocked
      await h.set(record({ fundedAt: 1, sweptAt: 2 }), { phase: "sweeping", startTime: 1 })
      expect(h.notificationStore.list()).toMatchObject([{ title: "Claiming @alice" }])
    })
  })

  it("only carries the active wallet's registration", async () => {
    const h = harness()
    h.producer.start()
    await h.set(record({ l2Address: `0x${"ee".repeat(32)}`, fundedAt: 1 }))
    expect(h.notificationStore.list()).toHaveLength(0)
  })
})
