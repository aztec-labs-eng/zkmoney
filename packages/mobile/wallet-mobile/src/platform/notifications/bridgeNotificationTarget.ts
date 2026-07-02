import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import { buildBridgeTxDetailDTO } from "../bridge/txDetail"
import { SIPADepositStore, type DepositRecord, type WithdrawalRecord } from "@obsidion/front-core"
import { asyncStorageAdapter } from "../adapters"
import type { AppNotificationEntry, BridgeNotificationTarget } from "./AppNotificationStore"
import {
  notificationTargetRegistry,
  type NotificationTargetRegistry,
  type ResolvedNotificationTarget,
} from "./notificationTargetRegistry"

function isBridgeTarget(
  target: AppNotificationEntry["target"],
): target is BridgeNotificationTarget {
  return target.type === "bridge.txDetail"
}

export function resolveBridgeNotificationTxDetail(
  notification: AppNotificationEntry,
  deposits: DepositRecord[],
  withdrawals: WithdrawalRecord[],
): NativeTxDetailDTO | null {
  const target = notification.target
  if (!isBridgeTarget(target)) return null

  if (target.bridgeKind === "deposit") {
    const sourceId = target.sourceId.toLowerCase()
    const record = deposits.find((deposit) => deposit.depositAddress.toLowerCase() === sourceId)
    if (record) return buildBridgeTxDetailDTO({ kind: "deposit", record })
    // SIPA completion notifications reuse the deposit target shape with the
    // SIPA address as sourceId; the store singleton is loaded at boot.
    const sipaRecord = SIPADepositStore.get(asyncStorageAdapter).get(sourceId as `0x${string}`)
    return sipaRecord ? buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: sipaRecord }) : null
  }

  if (target.bridgeKind === "withdrawal") {
    const sourceId = target.sourceId.toLowerCase()
    const l2TxHash = target.l2TxHash?.toLowerCase()
    const record = withdrawals.find(
      (withdrawal) =>
        withdrawal.localId.toLowerCase() === sourceId ||
        (l2TxHash != null && withdrawal.l2TxHash?.toLowerCase() === l2TxHash),
    )
    return record ? buildBridgeTxDetailDTO({ kind: "withdrawal", record }) : null
  }

  return null
}

export function resolveBridgeNotificationTarget(
  notification: AppNotificationEntry,
  deposits: DepositRecord[],
  withdrawals: WithdrawalRecord[],
): ResolvedNotificationTarget | null {
  const detail = resolveBridgeNotificationTxDetail(notification, deposits, withdrawals)
  return detail ? { type: "txDetail", detail } : null
}

export function registerBridgeNotificationTargets(
  registry: NotificationTargetRegistry = notificationTargetRegistry,
): void {
  registry.register("bridge.txDetail", (notification, context) =>
    resolveBridgeNotificationTarget(
      notification,
      context.deposits ?? [],
      context.withdrawals ?? [],
    ),
  )
}
