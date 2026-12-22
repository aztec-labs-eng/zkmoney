import type { LinkFacts, TransactionStatus } from "../../../types/transactions"
import { paylinkStatusFor, type PaylinkStatusKind } from "./paylinkStatus"

export type PaylinkRecovery = "cancel" | "reclaim"

export type PaylinkRowKind = "link" | "sent" | "received"

export type PaylinkRowState =
  | "pending"
  | "failed"
  | "cancelling"
  | "reclaiming"
  | "cancelled"
  | "reclaimed"
  | PaylinkStatusKind

const RECOVERED = { cancel: "cancelled", reclaim: "reclaimed" } as const

export interface PaylinkRowView {
  kind: PaylinkRowKind
  state?: PaylinkRowState
  canShare: boolean
  recovery: PaylinkRecovery | null
  recovering: PaylinkRecovery | null
  refunded: boolean
}

export function paylinkRowView(
  row: LinkFacts,
  opts: {
    status: TransactionStatus
    create: boolean
    linkStatus?: PaylinkStatusKind
    offer?: PaylinkRecovery | null
    refundStatus?: TransactionStatus
    refundStarting?: boolean
    retired?: boolean
    nowSec: number
  },
): PaylinkRowView {
  const { create } = opts
  const none = { canShare: false, recovery: null, recovering: null, refunded: false } as const
  if (opts.status === "failed") return { kind: "link", state: "failed", ...none }
  if (opts.status === "pending") {
    return { kind: "link", state: "pending", ...none, canShare: create && !!row.paylink }
  }
  if (!create) return { kind: "received", ...none }
  const kind = "sent"
  const refundLanded = !!row.refundTxHash && opts.refundStatus === "success"
  const linkStatus = refundLanded
    ? "refunded"
    : opts.linkStatus ?? paylinkStatusFor(row, opts.nowSec)
  const unspent = linkStatus === "awaitingClaim" || linkStatus === "expired"
  const refunding =
    opts.refundStarting || (!!row.refundTxHash && !row.isRefunded && opts.refundStatus !== "failed")
  if (unspent && refunding) {
    const recorded = row.refundTxHash && opts.refundStatus !== "failed" ? row.refundKind : undefined
    const recovering =
      recorded ??
      (row.untilClaimable != null && opts.nowSec > row.untilClaimable ? "reclaim" : "cancel")
    return {
      kind,
      state: recovering === "reclaim" ? "reclaiming" : "cancelling",
      ...none,
      recovering,
    }
  }
  const refunded = linkStatus === "refunded"
  return {
    kind,
    state: refunded && row.refundKind ? RECOVERED[row.refundKind] : linkStatus,
    canShare: !opts.retired && linkStatus === "awaitingClaim" && !!row.paylink,
    recovery: unspent && !opts.retired ? opts.offer ?? null : null,
    recovering: null,
    refunded,
  }
}
