import type { LinkFacts, TransactionStatus } from "../../../types/transactions"
import { paylinkStatusFor, type PaylinkStatusKind } from "./paylinkStatus"

/** A creator's way back to an unclaimed link's escrow: in-window cancel, or post-expiry reclaim. */
export type PaylinkRecovery = "cancel" | "reclaim"

/** Which link a row shows: one whose create is unsettled, one this account sent, or one it claimed. */
export type PaylinkRowKind = "link" | "sent" | "received"

/** Where a paylink row stands: its transaction's state, a refund in flight or landed, or its lifecycle. */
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
  /** The link can still be handed to a recipient. */
  canShare: boolean
  /** The recovery the row offers now. */
  recovery: PaylinkRecovery | null
  /** A refund of this link is on its way; the row offers nothing until it settles. */
  recovering: PaylinkRecovery | null
  /** The escrow came back to the creator. */
  refunded: boolean
}

/**
 * What a paylink row shows and offers, for the feed row and the detail sheet alike. The create
 * transaction's own state comes first: a pending create's link is shareable but holds no escrow
 * yet, and a failed one never escrowed anything. A settled link then reads its lifecycle, unless a
 * refund of it is in flight.
 *
 * `offer` is the recovery the escrow's windows allow (the caller's chain-time gate); this only
 * withholds it. A refund is in flight from `refundStarting` (this page is running it, before its
 * hash exists) until the transaction behind `row.refundTxHash` settles: `refundStatus` "success"
 * reads refunded ahead of the reconciler's flag, and "failed" returns the link to its recovery (the
 * reconciler then clears the hash). A refunded link reads `cancelled` or `reclaimed` by the
 * recovery that ran, or `refunded` where the row never recorded which.
 */
export function paylinkRowView(
  row: LinkFacts,
  opts: {
    /** The create's own state, or the claim's. */
    status: TransactionStatus
    /** A link this account created; else one it claimed. */
    create: boolean
    /** A fresher lifecycle than the row's own flags, e.g. the detail sheet's chain recheck. */
    linkStatus?: PaylinkStatusKind
    offer?: PaylinkRecovery | null
    refundStatus?: TransactionStatus
    refundStarting?: boolean
    /** Made on another rollup: nothing here can share or recover it. */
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
    // The kind is the live refund's only while its hash is: a failed try's goes with its hash.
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
