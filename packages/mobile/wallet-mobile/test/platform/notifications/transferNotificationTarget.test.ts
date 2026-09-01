import { describe, it, expect } from "vitest"

import type { AppNotificationEntry, TokenTransaction } from "@obsidion/front-core"
import {
  buildReceiveTxDetailDTO,
  registerTransferNotificationTargets,
  resolveTransferNotificationTarget,
} from "../../../src/platform/notifications/transferNotificationTarget"
import { NotificationTargetRegistry } from "../../../src/platform/notifications/notificationTargetRegistry"

function buildReceiveTx(overrides: Partial<TokenTransaction> = {}): TokenTransaction {
  return {
    action: "receive",
    token: {
      name: "Obsidion DAI",
      symbol: "DAI",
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

describe("resolveTransferNotificationTarget", () => {
  it("returns the projected NativeTxDetailDTO for a matching txHash", () => {
    const tx = buildReceiveTx()
    const notification: AppNotificationEntry = {
      id: "transfer:receive:" + tx.txHash,
      producer: "transferReceive",
      domain: "transfer",
      sourceId: tx.txHash,
      title: "Transfer received",
      description: "+5 DAI from alice",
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
      description: "+5 DAI from alice",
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
      description: "5 DAI arrived",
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
      description: "+5 DAI from alice",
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
      amountFormatted: "+5 DAI",
      counterparty: "alice",
      state: { kind: "completed" },
      bottomAction: "none",
    })
  })
})
