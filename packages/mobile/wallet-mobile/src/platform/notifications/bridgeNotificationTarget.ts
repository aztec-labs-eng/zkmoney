import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import { buildBridgeTxDetailDTO } from "../bridge/txDetail"
import { SIPADepositStore, WithdrawalStorage } from "@obsidion/front-core"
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
): NativeTxDetailDTO | null {
  const target = notification.target
  if (!isBridgeTarget(target)) return null

  if (target.bridgeKind === "withdrawal") {
    // Withdrawal done/failed notifications key by the record's localId (with
    // l2TxHash as a secondary handle); resolve against WithdrawalStorage, whose
    // singleton is loaded at boot.
    const sourceId = target.sourceId.toLowerCase()
    const store = WithdrawalStorage.get(asyncStorageAdapter)
    const record = store.get(sourceId) ?? (target.l2TxHash ? store.get(target.l2TxHash) : null)
    return record ? buildBridgeTxDetailDTO({ kind: "withdrawal", record }) : null
  }

  // SIPA completion notifications use the deposit target shape with the SIPA
  // address as sourceId; the store singleton is loaded at boot. A legacy
  // deposit target persisted before the cutover resolves to nothing.
  if (target.bridgeKind !== "deposit") return null
  const sourceId = target.sourceId.toLowerCase()
  const sipaRecord = SIPADepositStore.get(asyncStorageAdapter).get(sourceId as `0x${string}`)
  return sipaRecord ? buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: sipaRecord }) : null
}

export function resolveBridgeNotificationTarget(
  notification: AppNotificationEntry,
): ResolvedNotificationTarget | null {
  const detail = resolveBridgeNotificationTxDetail(notification)
  return detail ? { type: "txDetail", detail } : null
}

export function registerBridgeNotificationTargets(
  registry: NotificationTargetRegistry = notificationTargetRegistry,
): void {
  registry.register("bridge.txDetail", (notification) =>
    resolveBridgeNotificationTarget(notification),
  )
}
