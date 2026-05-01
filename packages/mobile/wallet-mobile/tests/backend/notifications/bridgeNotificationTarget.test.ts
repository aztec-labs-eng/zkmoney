import { describe, expect, it, vi } from "vitest"
import type { AppNotificationEntry } from "../../../src/backend/notifications"
import type { DepositRecord } from "../../../src/backend/deposits"
import type { WithdrawalRecord } from "../../../src/backend/bridge"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import { NotificationTargetRegistry } from "../../../src/backend/notifications"
import {
  registerBridgeNotificationTargets,
  resolveBridgeNotificationTxDetail,
} from "../../../src/backend/notifications/bridgeNotificationTarget"

const DEPOSIT_ADDRESS = "0x0000000000000000000000000000000000000001"
const WALLET_ADDRESS = "0x0000000000000000000000000000000000000002"
const WITHDRAWAL_RECIPIENT = "0x0000000000000000000000000000000000000003"
const L2_HASH = "0x0000000000000000000000000000000000000000000000000000000000000004"

function notification(
  target: AppNotificationEntry["target"],
): AppNotificationEntry {
  return {
    id: "notification",
    producer: "bridge",
    domain: "bridge",
    sourceId: "source",
    title: "Title",
    description: "Description",
    timestampMs: 1_700_000_000_000,
    systemIcon: "checkmark.circle.fill",
    severity: "success",
    read: false,
    target,
  }
}

function deposit(overrides: Partial<DepositRecord> = {}): DepositRecord {
  return {
    depositAddress: DEPOSIT_ADDRESS,
    l1TxHash: L2_HASH,
    l1ChainId: 1,
    amount: "10",
    tokenSymbol: "USDC",
    walletAddress: WALLET_ADDRESS,
    phase: "done",
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_100_000,
    ...overrides,
  } as DepositRecord
}

function withdrawal(overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord {
  return {
    localId: "local-withdrawal",
    l2TxHash: L2_HASH,
    recipient: WITHDRAWAL_RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "4",
    tokenSymbol: "USDC",
    phase: "done",
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_100_000,
    ...overrides,
  } as WithdrawalRecord
}

describe("resolveBridgeNotificationTxDetail", () => {
  it("opens a matching deposit detail target", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: DEPOSIT_ADDRESS.toLowerCase(),
      }),
      [deposit()],
      [],
    )

    expect(detail).toEqual(expect.objectContaining({ id: DEPOSIT_ADDRESS, kind: "deposit" }))
  })

  it("opens a matching withdrawal detail target by localId after l2TxHash is recorded", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "withdrawal",
        sourceId: "local-withdrawal",
        l2TxHash: L2_HASH,
      }),
      [],
      [withdrawal()],
    )

    expect(detail).toEqual(expect.objectContaining({ id: L2_HASH, kind: "withdrawal" }))
  })

  it("returns null for unsupported future target kinds", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({ type: "paylink.detail", sourceId: "paylink-1" }),
      [deposit()],
      [withdrawal()],
    )

    expect(detail).toBeNull()
  })

  it("returns null when the source bridge record no longer exists", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: DEPOSIT_ADDRESS.toLowerCase(),
      }),
      [],
      [],
    )

    expect(detail).toBeNull()
  })
})

describe("NotificationTargetRegistry", () => {
  it("dispatches bridge targets through the registry", () => {
    const registry = new NotificationTargetRegistry()
    registerBridgeNotificationTargets(registry)

    const resolved = registry.resolve(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: DEPOSIT_ADDRESS.toLowerCase(),
      }),
      { deposits: [deposit()], withdrawals: [] },
    )

    expect(resolved).toEqual({
      type: "txDetail",
      detail: expect.objectContaining({ id: DEPOSIT_ADDRESS, kind: "deposit" }),
    })
  })

  it("dispatches synthetic non-bridge targets without changing tap handlers", () => {
    const registry = new NotificationTargetRegistry()
    registry.register("paylink.detail", (entry) => ({
      type: "paylink.detail",
      sourceId: entry.target.sourceId,
    }))

    const resolved = registry.resolve(
      notification({ type: "paylink.detail", sourceId: "paylink-1" }),
      {},
    )

    expect(resolved).toEqual({ type: "paylink.detail", sourceId: "paylink-1" })
  })
})
