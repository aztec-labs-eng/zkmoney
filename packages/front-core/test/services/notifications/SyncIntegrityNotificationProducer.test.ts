import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  AppNotificationStore,
  SyncIntegrityNotificationProducer,
  TransferReceiveNotificationProducer,
  globalEventEmitter,
  receiveNotificationId,
  syncIntegrityNotificationInput,
  type IStorageAdapter,
  type SyncIntegrityEvent,
  type TokenTransaction,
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

const NOW = 1_700_000_100_000
const DROP: SyncIntegrityEvent = {
  anchor: 4210,
  expected: 5_000_000n,
  actual: 0n,
  txHashes: ["0xAbC1", "0xdef2"],
}

function buildProducer() {
  const notificationStore = new AppNotificationStore(new InMemoryStorage())
  const producer = new SyncIntegrityNotificationProducer({ notificationStore, now: () => NOW })
  return { notificationStore, producer }
}

function receive(txHash: string, noteDropped?: true): TokenTransaction {
  return {
    action: "receive",
    txHash,
    status: "success",
    timestamp: NOW,
    from: "alice",
    to: "me",
    token: {
      address: "0xtok",
      name: "DAI",
      symbol: "DAI",
      decimals: 18,
      logo: "",
      amount: 5,
      price: 1,
    },
    ...(noteDropped ? { noteDropped } : {}),
  } as TokenTransaction
}

beforeEach(() => {
  SyncIntegrityNotificationProducer.resetForTests()
  TransferReceiveNotificationProducer.resetForTests()
  globalEventEmitter.cleanup()
})

afterEach(() => {
  SyncIntegrityNotificationProducer.resetForTests()
  TransferReceiveNotificationProducer.resetForTests()
  globalEventEmitter.cleanup()
})

describe("syncIntegrityNotificationInput", () => {
  it("keys one error alert per anchor, targeting the flagged transfers", () => {
    const input = syncIntegrityNotificationInput(DROP, NOW)
    expect(input.id).toBe("sync:integrity:4210")
    expect(input.producer).toBe("syncIntegrity")
    expect(input.domain).toBe("sync")
    expect(input.severity).toBe("error")
    expect(input.title).toBe("Payment not received")
    expect(input.timestampMs).toBe(NOW)
    expect(input.target).toEqual({
      type: "sync.integrity",
      anchor: 4210,
      txHashes: ["0xAbC1", "0xdef2"],
    })
  })
})

describe("SyncIntegrityNotificationProducer", () => {
  it("mints exactly one entry per mismatched chunk, however often it is emitted", async () => {
    const { producer, notificationStore } = buildProducer()
    producer.start()
    globalEventEmitter.emitSyncIntegrity(DROP)
    globalEventEmitter.emitSyncIntegrity(DROP)
    await producer.flush()
    const entries = notificationStore.list()
    expect(entries).toHaveLength(1)
    expect(entries[0]!.id).toBe("sync:integrity:4210")
    expect(entries[0]!.systemIcon).toBe("exclamationmark.triangle")

    globalEventEmitter.emitSyncIntegrity({ ...DROP, anchor: 4300 })
    await producer.flush()
    expect(
      notificationStore
        .list()
        .map((e) => e.id)
        .sort(),
    ).toEqual(["sync:integrity:4210", "sync:integrity:4300"])
  })

  it("dismisses the success notice already minted for a flagged receive", async () => {
    const { producer, notificationStore } = buildProducer()
    const receiver = new TransferReceiveNotificationProducer({
      notificationStore,
      accountTransactions: async () => null,
    })
    receiver.start()
    globalEventEmitter.emitIncomingTransfer(receive("0xAbC1"))
    await receiver.flush()
    expect(notificationStore.get(receiveNotificationId("0xAbC1"))?.dismissedAt).toBeUndefined()

    producer.start()
    globalEventEmitter.emitSyncIntegrity(DROP)
    await producer.flush()
    expect(notificationStore.get(receiveNotificationId("0xAbC1"))?.dismissedAt).toBe(NOW)
    expect(
      notificationStore
        .list()
        .filter((e) => !e.dismissedAt)
        .map((e) => e.id),
    ).toEqual(["sync:integrity:4210"])
    receiver.stop()
  })

  it("with both producers registered, a dropped receive yields the alert and no success notice", async () => {
    const { producer, notificationStore } = buildProducer()
    const flagged = receive("0xdef2", true)
    const receiver = new TransferReceiveNotificationProducer({
      notificationStore,
      // Startup reconciliation sees the flagged row too and must stay silent about it.
      accountTransactions: async () => [flagged],
      now: () => NOW,
    })
    receiver.start()
    producer.start()
    // The coordinator flags the chunk before the scanner inserts its rows.
    globalEventEmitter.emitSyncIntegrity(DROP)
    globalEventEmitter.emitIncomingTransfer(flagged)
    await producer.flush()
    await receiver.flush()

    expect(notificationStore.list().map((e) => e.id)).toEqual(["sync:integrity:4210"])
    expect(notificationStore.get(receiveNotificationId("0xdef2"))).toBeNull()
    receiver.stop()
  })

  it("stop() unsubscribes; start() is idempotent", async () => {
    const { producer, notificationStore } = buildProducer()
    producer.start()
    producer.start()
    producer.stop()
    globalEventEmitter.emitSyncIntegrity(DROP)
    await producer.flush()
    expect(notificationStore.list()).toHaveLength(0)
  })
})
