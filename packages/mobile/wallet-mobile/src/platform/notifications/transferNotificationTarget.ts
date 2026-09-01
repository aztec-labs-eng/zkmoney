import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import {
  displayReceiveFrom,
  isReceiveTransaction,
  type AppNotificationEntry,
  type TokenTransaction,
  type Transaction,
  type TransferNotificationTarget,
} from "@obsidion/front-core"
import {
  notificationTargetRegistry,
  type NotificationTargetRegistry,
  type ResolvedNotificationTarget,
} from "./notificationTargetRegistry"

function isTransferTarget(
  target: AppNotificationEntry["target"],
): target is TransferNotificationTarget {
  return target.type === "transfer.txDetail"
}

/**
 * Direct `TokenTransaction → NativeTxDetailDTO` projection for
 * `kind: "transferReceived"`. Doesn't reuse the private
 * `buildTxDetailDTO` functions in the tab layouts (they take
 * `NativeHomeTransactionDTO`, not `TokenTransaction`, and unifying
 * them is out of scope). Implementation kept minimal — the Swift
 * detail sheet pulls richer fields from native models if needed.
 */
export function buildReceiveTxDetailDTO(tx: TokenTransaction): NativeTxDetailDTO {
  return {
    id: tx.txHash,
    kind: "transferReceived",
    counterparty: displayReceiveFrom(tx),
    amountFormatted: `+${tx.token.amount} ${tx.token.symbol}`,
    createdOn: new Date(tx.timestamp).toLocaleString(),
    transactionId: tx.txHash,
    state: { kind: "completed" },
    steps: [],
    bottomAction: "none",
  }
}

export function resolveTransferNotificationTarget(
  notification: AppNotificationEntry,
  transactions: Transaction[],
): ResolvedNotificationTarget | null {
  if (!isTransferTarget(notification.target)) return null
  const txHash = notification.target.txHash
  const tx = transactions.find((t) => isReceiveTransaction(t) && t.txHash === txHash)
  if (!tx) return null
  return { type: "txDetail", detail: buildReceiveTxDetailDTO(tx as TokenTransaction) }
}

export function registerTransferNotificationTargets(
  registry: NotificationTargetRegistry = notificationTargetRegistry,
): void {
  registry.register("transfer.txDetail", (notification, context) =>
    resolveTransferNotificationTarget(notification, context.transactions ?? []),
  )
}
