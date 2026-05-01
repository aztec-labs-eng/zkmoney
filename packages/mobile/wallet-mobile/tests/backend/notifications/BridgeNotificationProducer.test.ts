import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ActivityItem, BridgeActivityItem } from "../../../src/backend/bridge"
import {
  AppNotificationStore,
  BridgeNotificationProducer,
  NotificationProducerRegistry,
} from "../../../src/backend/notifications"
import type { DepositRecord } from "../../../src/backend/deposits"
import type { WithdrawalRecord } from "../../../src/backend/bridge"
import { InMemoryStorage } from "../../helpers/InMemoryStorage"

const DEPOSIT_ADDRESS = "0x0000000000000000000000000000000000000001"
const WALLET_ADDRESS = "0x0000000000000000000000000000000000000002"
const WITHDRAWAL_RECIPIENT = "0x0000000000000000000000000000000000000003"
const L2_HASH = "0x0000000000000000000000000000000000000000000000000000000000000004"

class FakeBridgeFeed {
  private listeners = new Set<(items: ActivityItem[]) => void>()
  private items: ActivityItem[] = []

  list(): ActivityItem[] {
    return this.items
  }

  onChanged(listener: (items: ActivityItem[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(items: ActivityItem[]): void {
    this.items = items
    for (const listener of this.listeners) listener(items)
  }

  listenerCount(): number {
    return this.listeners.size
  }
}

function deposit(overrides: Partial<DepositRecord> = {}): BridgeActivityItem {
  return {
    kind: "bridge.deposit",
    record: {
      depositAddress: DEPOSIT_ADDRESS,
      l1TxHash: L2_HASH,
      l1ChainId: 1,
      amount: "10",
      tokenSymbol: "USDC",
      walletAddress: WALLET_ADDRESS,
      phase: "done",
      startTime: 900,
      endTime: 1_100,
      ...overrides,
    } as DepositRecord,
  }
}

function withdrawal(overrides: Partial<WithdrawalRecord> = {}): BridgeActivityItem {
  return {
    kind: "bridge.withdrawal",
    record: {
      localId: "withdraw-local-id",
      l2TxHash: L2_HASH,
      recipient: WITHDRAWAL_RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "4",
      tokenSymbol: "USDC",
      phase: "failed",
      startTime: 900,
      endTime: 1_100,
      ...overrides,
    } as WithdrawalRecord,
  }
}

describe("BridgeNotificationProducer", () => {
  let feed: FakeBridgeFeed
  let notifications: AppNotificationStore
  let producer: BridgeNotificationProducer

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    feed = new FakeBridgeFeed()
    notifications = new AppNotificationStore(new InMemoryStorage())
    producer = new BridgeNotificationProducer(feed, notifications)
  })

  afterEach(() => {
    producer.stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("creates one unread success notification for a fresh done deposit", async () => {
    producer.start()

    feed.emit([deposit({ phase: "done" })])
    await producer.flush()

    expect(notifications.list()).toEqual([
      expect.objectContaining({
        id: `bridge:deposit:${DEPOSIT_ADDRESS.toLowerCase()}:done`,
        producer: "bridge",
        domain: "bridge",
        title: "Deposit complete",
        read: false,
        target: {
          type: "bridge.txDetail",
          bridgeKind: "deposit",
          sourceId: DEPOSIT_ADDRESS.toLowerCase(),
        },
      }),
    ])
  })

  it("creates one unread failure notification for a fresh failed withdrawal", async () => {
    producer.start()

    feed.emit([withdrawal({ phase: "failed" })])
    await producer.flush()

    expect(notifications.list()).toEqual([
      expect.objectContaining({
        id: "bridge:withdrawal:withdraw-local-id:failed",
        title: "Withdrawal failed",
        severity: "error",
        target: {
          type: "bridge.txDetail",
          bridgeKind: "withdrawal",
          sourceId: "withdraw-local-id",
          l2TxHash: L2_HASH,
        },
      }),
    ])
  })

  it("ignores stalled, expired, and in-flight bridge phases", async () => {
    producer.start()

    feed.emit([
      deposit({ phase: "stalled", endTime: undefined }),
      deposit({
        phase: "expired",
        depositAddress: `${DEPOSIT_ADDRESS.slice(0, -1)}5` as `0x${string}`,
      }),
      withdrawal({ phase: "awaiting_proven", endTime: undefined }),
    ])
    await producer.flush()

    expect(notifications.list()).toEqual([])
  })

  it("warns and skips terminal records without endTime", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    producer.start()

    feed.emit([deposit({ phase: "done", endTime: undefined })])
    await producer.flush()

    expect(notifications.list()).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      "[BridgeNotificationProducer] terminal bridge record missing endTime:",
      expect.objectContaining({ kind: "bridge.deposit", phase: "done" }),
    )
  })

  it("does not create notifications for terminal records older than the startup baseline", async () => {
    producer.start()

    feed.emit([deposit({ phase: "done", endTime: 999 })])
    await producer.flush()

    expect(notifications.list()).toEqual([])
  })

  it("dedupes repeated feed snapshots by stable source event id", async () => {
    producer.start()
    const item = withdrawal({ phase: "done" })

    feed.emit([item])
    feed.emit([item])
    await producer.flush()

    expect(notifications.list()).toHaveLength(1)
    expect(notifications.list()[0].id).toBe("bridge:withdrawal:withdraw-local-id:done")
  })

  it("keeps withdrawal dedupe and tap target stable after l2TxHash is recorded", async () => {
    producer.start()

    feed.emit([
      withdrawal({
        localId: "original-local-id",
        l2TxHash: L2_HASH,
        phase: "done",
      }),
    ])
    await producer.flush()

    expect(notifications.list()[0]).toMatchObject({
      id: "bridge:withdrawal:original-local-id:done",
      target: {
        sourceId: "original-local-id",
        l2TxHash: L2_HASH,
      },
    })
  })

  it("starts idempotently", async () => {
    producer.start()
    producer.start()

    expect(feed.listenerCount()).toBe(1)

    feed.emit([deposit({ phase: "done" })])
    await producer.flush()

    expect(notifications.list()).toHaveLength(1)
  })

  it("can stop and restart without leaking feed listeners", async () => {
    producer.start()
    producer.stop()
    producer.start()

    expect(feed.listenerCount()).toBe(1)

    feed.emit([deposit({ phase: "done" })])
    await producer.flush()

    expect(notifications.list()).toHaveLength(1)
  })

  it("runs through the producer registry", async () => {
    const registry = new NotificationProducerRegistry()
    registry.register(producer)
    registry.start()

    feed.emit([withdrawal({ phase: "done" })])
    await registry.flush()

    expect(notifications.list()[0]).toEqual(
      expect.objectContaining({
        id: "bridge:withdrawal:withdraw-local-id:done",
      }),
    )

    registry.stop()
    expect(feed.listenerCount()).toBe(0)
  })
})
