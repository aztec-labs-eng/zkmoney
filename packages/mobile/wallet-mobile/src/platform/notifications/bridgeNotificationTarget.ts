import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import { buildBridgeTxDetailDTO } from "../bridge/txDetail"
import type { DepositRecord } from "../deposits/DepositStore"
import type { WithdrawalRecord } from "../bridge/types"
import type { AppNotificationEntry, BridgeNotificationTarget } from "./AppNotificationStore"
import {
  notificationTargetRegistry,
  type NotificationTargetRegistry,
  type ResolvedNotificationTarget,
} from "./notificationTargetRegistry"

function isBridgeTarget(target: AppNotificationEntry["target"]): target is BridgeNotificationTarget {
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
    const record = deposits.find(
      (deposit) => deposit.depositAddress.toLowerCase() === sourceId,
    )
    return record ? buildBridgeTxDetailDTO({ kind: "deposit", record }) : null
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
