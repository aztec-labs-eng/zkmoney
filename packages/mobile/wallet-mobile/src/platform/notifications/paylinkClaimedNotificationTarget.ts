import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import { buildPaylinkHistoryDetail } from "../../utils/paylinkHistoryDetail"
import {
  isPaylinkTransaction,
  type AppNotificationEntry,
  type PaylinkClaimedNotificationTarget,
  type PaylinkTransaction,
  type Transaction,
} from "@obsidion/front-core"
import {
  notificationTargetRegistry,
  type NotificationTargetRegistry,
  type ResolvedNotificationTarget,
} from "./notificationTargetRegistry"

function isPaylinkClaimedTarget(
  target: AppNotificationEntry["target"],
): target is PaylinkClaimedNotificationTarget {
  return target.type === "paylink.claimed"
}

/**
 * Project a creator paylink row to the paylink-mode tx-detail DTO. Returns null
 * when the row's link material was scrubbed/missing (`buildPaylinkHistoryDetail`
 * returns null) so a stale notification tap degrades gracefully.
 */
export function buildPaylinkClaimTxDetailDTO(tx: PaylinkTransaction): NativeTxDetailDTO | null {
  const amountFormatted = tx.token ? `${tx.token.amount} ${tx.token.symbol}` : ""
  const counterparty = tx.to ?? ""
  const paylink = buildPaylinkHistoryDetail(tx, amountFormatted, counterparty, undefined)
  if (!paylink) return null
  return {
    id: tx.txHash,
    kind: "paylink",
    counterparty,
    amountFormatted,
    createdOn: new Date(tx.timestamp).toLocaleString(),
    transactionId: tx.txHash,
    state: { kind: "completed" },
    steps: [],
    flowKind: "paylink-create",
    highLevelStatus: "successful",
    bottomAction: "none",
    paylink,
  }
}

export function resolvePaylinkClaimedTarget(
  notification: AppNotificationEntry,
  transactions: Transaction[],
): ResolvedNotificationTarget | null {
  if (!isPaylinkClaimedTarget(notification.target)) return null
  const txHash = notification.target.txHash
  const tx = transactions.filter(isPaylinkTransaction).find((t) => t.txHash === txHash)
  if (!tx) return null
  const detail = buildPaylinkClaimTxDetailDTO(tx)
  return detail ? { type: "txDetail", detail } : null
}

export function registerPaylinkClaimedNotificationTargets(
  registry: NotificationTargetRegistry = notificationTargetRegistry,
): void {
  registry.register("paylink.claimed", (notification, context) =>
    resolvePaylinkClaimedTarget(notification, context.transactions ?? []),
  )
}
