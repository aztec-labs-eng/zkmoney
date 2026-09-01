import type { NativeTxDetailDTO } from "../../../modules/native-ui"
import type {
  AppNotificationEntry,
  ReorgNotificationTarget,
  Transaction,
} from "@obsidion/front-core"
import {
  notificationTargetRegistry,
  type NotificationTargetRegistry,
  type ResolvedNotificationTarget,
} from "./notificationTargetRegistry"

function isReorgTarget(target: AppNotificationEntry["target"]): target is ReorgNotificationTarget {
  return target.type === "reorg.txDetail"
}

/**
 * Minimal generic projection: reorg outcomes can hit any txHash-bearing row
 * kind, so this maps the shared Base fields only. The Swift detail sheet
 * degrades gracefully on missing kind-specific data.
 */
export function buildReorgTxDetailDTO(tx: Transaction): NativeTxDetailDTO {
  const token = (tx as { token?: { amount: number; symbol: string } }).token
  // BaseTransaction.kind is wider than the DTO's flowKind union.
  const flowKind =
    tx.kind === "send" || tx.kind === "withdraw" || tx.kind === "paylink-create"
      ? tx.kind
      : undefined
  return {
    id: tx.txHash,
    kind: "transferSent",
    counterparty: (tx as { to?: string }).to ?? "",
    amountFormatted: token ? `${token.amount} ${token.symbol}` : "",
    createdOn: new Date(tx.timestamp).toLocaleString(),
    transactionId: tx.txHash,
    state: { kind: tx.status === "pending" ? "pending" : "completed" },
    steps: [],
    flowKind,
    highLevelStatus:
      tx.status === "failed" ? "failed" : tx.status === "success" ? "successful" : "pending",
    bottomAction: "none",
  }
}

export function resolveReorgNotificationTarget(
  notification: AppNotificationEntry,
  transactions: Transaction[],
  /**
   * Withdrawal-originated outcomes (dropped burn, freeze sweep) carry the burn's L2 hash but
   * live in WithdrawalStorage, not TransactionStorage. The registration site injects this
   * lookup (it owns the storage adapter); without it those targets resolve to null.
   */
  resolveWithdrawalDetail?: (txHash: string) => NativeTxDetailDTO | null,
): ResolvedNotificationTarget | null {
  if (!isReorgTarget(notification.target)) return null
  const txHash = notification.target.txHash.toLowerCase()
  const tx = transactions.find((t) => (t.txHash ?? "").toLowerCase() === txHash)
  if (tx) return { type: "txDetail", detail: buildReorgTxDetailDTO(tx) }
  const withdrawalDetail = resolveWithdrawalDetail?.(txHash)
  return withdrawalDetail ? { type: "txDetail", detail: withdrawalDetail } : null
}

export function registerReorgNotificationTargets(
  registry: NotificationTargetRegistry = notificationTargetRegistry,
  resolveWithdrawalDetail?: (txHash: string) => NativeTxDetailDTO | null,
): void {
  registry.register("reorg.txDetail", (notification, context) =>
    resolveReorgNotificationTarget(
      notification,
      context.transactions ?? [],
      resolveWithdrawalDetail,
    ),
  )
}
