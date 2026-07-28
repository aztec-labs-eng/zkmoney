import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AppNotificationEntry } from "../../../src/platform/notifications"

vi.mock("../../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxUrl: (hash: string) => `https://l2.example/tx/${hash}`,
}))

// The bridge resolver reads the SIPA store singleton via the RN AsyncStorage
// adapter — mock the adapter module (RN package doesn't parse under node)
// and give the store an empty view unless a test seeds it.
vi.mock("../../../src/platform/adapters", () => ({
  asyncStorageAdapter: {},
}))
const sipaStoreGet = vi.fn<(address: string) => unknown>(() => undefined)
const withdrawalStoreGet = vi.fn<(handle: string) => unknown>(() => null)
vi.mock("@obsidion/front-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/front-core")>()
  return {
    ...actual,
    SIPADepositStore: { get: () => ({ get: sipaStoreGet }) },
    WithdrawalStorage: { get: () => ({ get: withdrawalStoreGet }) },
    // `buildBridgeTxDetailDTO` (via txDetail) reads this for the delayed
    // sub-label; the target resolver only exercises terminal records, so a
    // constant `false` is sufficient here.
    isWithdrawalDelayed: () => false,
  }
})

import { NotificationTargetRegistry } from "../../../src/platform/notifications"
import {
  registerBridgeNotificationTargets,
  resolveBridgeNotificationTxDetail,
} from "../../../src/platform/notifications/bridgeNotificationTarget"

const SIPA_ADDRESS = "0x00000000000000000000000000000000000000aa"
const L2_HASH = "0x0000000000000000000000000000000000000000000000000000000000000004"

beforeEach(() => {
  sipaStoreGet.mockClear()
  withdrawalStoreGet.mockClear()
})

function notification(target: AppNotificationEntry["target"]): AppNotificationEntry {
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

function seedSipaRecord(): void {
  sipaStoreGet.mockReturnValueOnce({
    sipaAddress: SIPA_ADDRESS,
    recipientL2Address: "0x1",
    messageSecret: "0x2",
    recipientHash: "0x3",
    recoveryAddress: "0x4",
    l1ChainId: 11155111,
    amount: "1",
    tokenSymbol: "BOLD",
    phase: "claimed",
    startTime: 1_700_000_000_000,
  })
}

function seedWithdrawalRecord(): void {
  withdrawalStoreGet.mockReturnValueOnce({
    localId: "local-withdrawal",
    l2TxHash: L2_HASH,
    recipient: "0x0000000000000000000000000000000000000003",
    recipientProvenance: "saved-recipient",
    amount: "4",
    tokenSymbol: "BOLD",
    phase: "done",
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_100_000,
  })
}

describe("resolveBridgeNotificationTxDetail (SIPA — the only bridge source)", () => {
  it("opens a matching SIPA deposit detail target", () => {
    seedSipaRecord()

    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: SIPA_ADDRESS,
      }),
    )

    expect(sipaStoreGet).toHaveBeenCalledWith(SIPA_ADDRESS)
    expect(detail).toEqual(expect.objectContaining({ id: SIPA_ADDRESS, kind: "deposit" }))
  })

  it("returns null for unsupported future target kinds", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({ type: "paylink.detail", sourceId: "paylink-1" }),
    )

    expect(detail).toBeNull()
  })

  it("returns null when the source SIPA record no longer exists", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: SIPA_ADDRESS,
      }),
    )

    expect(detail).toBeNull()
  })

  it("opens a matching withdrawal detail target by localId", () => {
    seedWithdrawalRecord()

    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "withdrawal",
        sourceId: "local-withdrawal",
        l2TxHash: L2_HASH,
      }),
    )

    expect(withdrawalStoreGet).toHaveBeenCalledWith("local-withdrawal")
    expect(detail).toEqual(expect.objectContaining({ id: L2_HASH, kind: "withdrawal" }))
    // The withdrawal branch does not touch the SIPA store.
    expect(sipaStoreGet).not.toHaveBeenCalled()
  })

  it("returns null when the withdrawal record no longer exists", () => {
    const detail = resolveBridgeNotificationTxDetail(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "withdrawal",
        sourceId: "gone",
      }),
    )

    expect(detail).toBeNull()
  })
})

describe("NotificationTargetRegistry", () => {
  it("dispatches bridge targets through the registry", () => {
    seedSipaRecord()
    const registry = new NotificationTargetRegistry()
    registerBridgeNotificationTargets(registry)

    const resolved = registry.resolve(
      notification({
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: SIPA_ADDRESS,
      }),
      {},
    )

    expect(resolved).toEqual({
      type: "txDetail",
      detail: expect.objectContaining({ id: SIPA_ADDRESS, kind: "deposit" }),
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
