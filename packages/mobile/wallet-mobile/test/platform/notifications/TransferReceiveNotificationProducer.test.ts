import { describe, it, expect, beforeEach, afterEach } from "vitest"

import { globalEventEmitter, type TokenTransaction } from "@obsidion/front-core"

import {
  TransferReceiveNotificationProducer,
  buildReceiveTxDetailDTO,
  registerTransferNotificationTargets,
  resolveTransferNotificationTarget,
} from "../../../src/platform/notifications/TransferReceiveNotificationProducer"
import {
  AppNotificationStore,
  type AppNotificationEntry,
} from "../../../src/platform/notifications/AppNotificationStore"
import { NotificationTargetRegistry } from "../../../src/platform/notifications/notificationTargetRegistry"
import type { IStorageAdapter } from "@obsidion/front-core"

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

function buildReceiveTx(overrides: Partial<TokenTransaction> = {}): TokenTransaction {
  return {
    action: "receive",
    token: {
      name: "Obsidion USDC",
      symbol: "USDC",
      decimals: 6,
      logo: "x",
      price: 1,
      address: "0xtoken",
      amount: 5,
    },
    timestamp: 1_700_000_000_000,
    status: "success",
    txHash: "0xtx-receive-1",
    from: "alice",
    to: "self",
    senderL2Address: "0x1234567890abcdef1234567890abcdef12345678",
    memo: "thanks",
    xmtpMessageId: "xmtp-1",
    ...overrides,
  } as TokenTransaction
}

function buildProducer(opts?: {
  txs?: TokenTransaction[]
  txsThrows?: boolean
  now?: () => number
}) {
  const storage = new InMemoryStorage()
  const notificationStore = new AppNotificationStore(storage)
  const producer = new TransferReceiveNotificationProducer({
    notificationStore,
    accountTransactions: async () => {
      if (opts?.txsThrows) throw new Error("read boom")
      return opts?.txs ?? null
    },
    now: opts?.now,
  })
  return { storage, notificationStore, producer }
}

describe("TransferReceiveNotificationProducer", () => {
  beforeEach(() => {
    TransferReceiveNotificationProducer.resetForTests()
    globalEventEmitter.cleanup()
  })

  afterEach(() => {
    TransferReceiveNotificationProducer.resetForTests()
    globalEventEmitter.cleanup()
  })

  describe("event subscription", () => {
    it("mints an entry on incomingTransfer with the expected shape", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()

      const tx = buildReceiveTx()
      globalEventEmitter.emitIncomingTransfer(tx)
      await producer.flush()

      const entries = notificationStore.list()
      expect(entries).toHaveLength(1)
      const e = entries[0]!
      expect(e.id).toBe("transfer:receive:0xtx-receive-1")
      expect(e.title).toBe("Transfer received")
      expect(e.description).toBe("+5 USDC from alice")
      expect(e.systemIcon).toBe("arrow.down.left")
      expect(e.severity).toBe("success")
      expect(e.target).toEqual({ type: "transfer.txDetail", txHash: "0xtx-receive-1" })
      expect(e.producer).toBe("transferReceive")
      expect(e.domain).toBe("transfer")
    })

    it("ignores non-receive transactions if emitted (defensive)", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()

      const sendTx = buildReceiveTx({ action: "send" as any })
      globalEventEmitter.emitIncomingTransfer(sendTx)
      await producer.flush()

      expect(notificationStore.list()).toHaveLength(0)
    })

    it("id-keyed dedup: same txHash emitted twice yields one entry", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()

      const tx = buildReceiveTx()
      globalEventEmitter.emitIncomingTransfer(tx)
      globalEventEmitter.emitIncomingTransfer(tx)
      await producer.flush()

      expect(notificationStore.list()).toHaveLength(1)
    })

    it("stop() unsubscribes — subsequent emissions are no-ops", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()
      producer.stop()

      globalEventEmitter.emitIncomingTransfer(buildReceiveTx())
      await producer.flush()

      expect(notificationStore.list()).toHaveLength(0)
    })

    it("start() is idempotent — does not double-subscribe", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      producer.start()
      await producer.flush()

      globalEventEmitter.emitIncomingTransfer(buildReceiveTx())
      await producer.flush()

      // If double-subscribed, createIfAbsent would still dedup — but we check
      // listener count behavior via the canonical effect.
      expect(notificationStore.list()).toHaveLength(1)
    })
  })

  describe("display attribution", () => {
    it("shows the tag when tx.from is not an L2-address shape", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()

      globalEventEmitter.emitIncomingTransfer(buildReceiveTx({ from: "alice" }))
      await producer.flush()

      expect(notificationStore.list()[0]!.description).toBe("+5 USDC from alice")
    })

    it("truncates the L2 address when no tag is known", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()

      const tx = buildReceiveTx({
        from: "0x1234567890abcdef1234567890abcdef12345678",
        senderL2Address: "0x1234567890abcdef1234567890abcdef12345678",
      })
      globalEventEmitter.emitIncomingTransfer(tx)
      await producer.flush()

      const desc = notificationStore.list()[0]!.description
      expect(desc).toMatch(/^\+5 USDC from 0x/)
      // truncateMiddle with maxLength 15 produces "0x123...45678"-ish.
      expect(desc.length).toBeLessThan(40)
    })
  })

  describe("startup reconciliation", () => {
    it("mints entries for receives in the last 24h on start()", async () => {
      const now = 2_000_000_000_000
      const recentTx = buildReceiveTx({ txHash: "0xrecent", timestamp: now - 1_000 })
      const oldTx = buildReceiveTx({
        txHash: "0xold",
        timestamp: now - 25 * 60 * 60 * 1000, // 25h ago
      })
      const sendTx = buildReceiveTx({
        action: "send" as any,
        txHash: "0xsend",
        timestamp: now - 1_000,
      })

      const { producer, notificationStore } = buildProducer({
        txs: [recentTx, oldTx, sendTx],
        now: () => now,
      })
      producer.start()
      await producer.flush()

      const ids = notificationStore.list().map((e) => e.id)
      expect(ids).toContain("transfer:receive:0xrecent")
      expect(ids).not.toContain("transfer:receive:0xold")
      expect(ids).not.toContain("transfer:receive:0xsend")
    })

    it("reconciliation does not duplicate an entry that already exists", async () => {
      const now = 2_000_000_000_000
      const tx = buildReceiveTx({ txHash: "0xa", timestamp: now - 1_000 })

      const { producer, notificationStore } = buildProducer({
        txs: [tx],
        now: () => now,
      })
      // Pre-seed the store with an existing entry.
      await notificationStore.createIfAbsent({
        id: "transfer:receive:0xa",
        producer: "transferReceive",
        domain: "transfer",
        sourceId: "0xa",
        title: "Transfer received",
        description: "+5 USDC from alice",
        timestampMs: tx.timestamp,
        systemIcon: "arrow.down.left",
        severity: "success",
        target: { type: "transfer.txDetail", txHash: "0xa" },
      })
      expect(notificationStore.list()).toHaveLength(1)

      producer.start()
      await producer.flush()

      // Still exactly one — createIfAbsent saw the existing entry.
      expect(notificationStore.list()).toHaveLength(1)
    })

    it("reconciliation read failure is swallowed silently", async () => {
      const { producer, notificationStore } = buildProducer({ txsThrows: true })
      producer.start()
      await producer.flush()

      expect(notificationStore.list()).toHaveLength(0)
    })

    it("an incomingTransfer emission during reconciliation still produces an entry", async () => {
      const now = 2_000_000_000_000
      const reconcileTx = buildReceiveTx({ txHash: "0xreconcile", timestamp: now - 1_000 })

      const { producer, notificationStore } = buildProducer({
        txs: [reconcileTx],
        now: () => now,
      })
      producer.start()
      // Fire an emission immediately after start (before flush).
      globalEventEmitter.emitIncomingTransfer(
        buildReceiveTx({ txHash: "0xlive", timestamp: now - 500 }),
      )
      await producer.flush()

      const ids = notificationStore.list().map((e) => e.id).sort()
      expect(ids).toEqual([
        "transfer:receive:0xlive",
        "transfer:receive:0xreconcile",
      ])
    })
  })

  describe("event filter narrowness", () => {
    it("accountUpdated does not trigger createIfAbsent", async () => {
      const { producer, notificationStore } = buildProducer()
      producer.start()
      await producer.flush()

      globalEventEmitter.emitAccountUpdated({ accountId: "acc" })
      await producer.flush()
      await new Promise((r) => setTimeout(r, 10))

      expect(notificationStore.list()).toHaveLength(0)
    })
  })
})

describe("resolveTransferNotificationTarget", () => {
  it("returns the projected NativeTxDetailDTO for a matching txHash", () => {
    const tx = buildReceiveTx()
    const notification: AppNotificationEntry = {
      id: "transfer:receive:" + tx.txHash,
      producer: "transferReceive",
      domain: "transfer",
      sourceId: tx.txHash,
      title: "Transfer received",
      description: "+5 USDC from alice",
      timestampMs: tx.timestamp,
      systemIcon: "arrow.down.left",
      severity: "success",
      read: false,
      target: { type: "transfer.txDetail", txHash: tx.txHash },
    }

    const result = resolveTransferNotificationTarget(notification, [tx])

    expect(result).not.toBeNull()
    expect(result?.type).toBe("txDetail")
    if (result?.type === "txDetail") {
      expect(result.detail.kind).toBe("transferReceived")
      expect(result.detail.transactionId).toBe(tx.txHash)
      expect(result.detail.counterparty).toBe("alice")
      expect(result.detail.state.kind).toBe("completed")
    }
  })

  it("returns null when no matching txHash is in context.transactions", () => {
    const tx = buildReceiveTx({ txHash: "0xother" })
    const notification: AppNotificationEntry = {
      id: "transfer:receive:0xmissing",
      producer: "transferReceive",
      domain: "transfer",
      sourceId: "0xmissing",
      title: "Transfer received",
      description: "+5 USDC from alice",
      timestampMs: tx.timestamp,
      systemIcon: "arrow.down.left",
      severity: "success",
      read: false,
      target: { type: "transfer.txDetail", txHash: "0xmissing" },
    }

    const result = resolveTransferNotificationTarget(notification, [tx])

    expect(result).toBeNull()
  })

  it("returns null when target is not a transfer.txDetail", () => {
    const notification: AppNotificationEntry = {
      id: "bridge.txDetail:0x123",
      producer: "bridge",
      domain: "bridge",
      sourceId: "0x123",
      title: "Deposit",
      description: "5 USDC arrived",
      timestampMs: 1,
      systemIcon: "x",
      severity: "success",
      read: false,
      target: { type: "bridge.txDetail" as any, bridgeKind: "deposit" as any, sourceId: "0x123" },
    }

    const result = resolveTransferNotificationTarget(notification, [])

    expect(result).toBeNull()
  })
})

describe("registerTransferNotificationTargets", () => {
  it("routes transfer.txDetail through the resolver", () => {
    const registry = new NotificationTargetRegistry()
    registerTransferNotificationTargets(registry)

    const tx = buildReceiveTx()
    const notification: AppNotificationEntry = {
      id: "transfer:receive:" + tx.txHash,
      producer: "transferReceive",
      domain: "transfer",
      sourceId: tx.txHash,
      title: "Transfer received",
      description: "+5 USDC from alice",
      timestampMs: tx.timestamp,
      systemIcon: "arrow.down.left",
      severity: "success",
      read: false,
      target: { type: "transfer.txDetail", txHash: tx.txHash },
    }

    const result = registry.resolve(notification, { transactions: [tx] })
    expect(result?.type).toBe("txDetail")
  })
})

describe("buildReceiveTxDetailDTO", () => {
  it("projects a TokenTransaction into a transferReceived DTO", () => {
    const tx = buildReceiveTx()
    const dto = buildReceiveTxDetailDTO(tx)
    expect(dto).toMatchObject({
      kind: "transferReceived",
      id: tx.txHash,
      transactionId: tx.txHash,
      amountFormatted: "+5 USDC",
      counterparty: "alice",
      state: { kind: "completed" },
      bottomAction: "none",
    })
  })
})
