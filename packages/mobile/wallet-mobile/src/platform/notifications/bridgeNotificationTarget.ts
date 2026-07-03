import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import { buildBridgeTxDetailDTO } from "../bridge/txDetail"
import { SIPADepositStore } from "@obsidion/front-core"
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

  // SIPA completion notifications use the deposit target shape with the SIPA
  // address as sourceId (the only bridge source since the legacy stacks were
  // removed); the store singleton is loaded at boot. A legacy deposit or
  // withdrawal target persisted before the cutover resolves to nothing.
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
