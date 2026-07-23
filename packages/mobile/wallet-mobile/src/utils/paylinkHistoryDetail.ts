import {
  paylinkRefundEligibility,
  type PaylinkTransaction,
  type PaylinkRefundIneligibleReason,
} from "@obsidion/front-core"
import type { NativeSendFundsLinkSuccessDetail } from "../../modules/native-ui"

/** CTA label for an eligible creator-side refund (grace + expired). */
export const RECLAIM_FUNDS_LABEL = "Reclaim funds"

/** Coarse claim-lifecycle state for the status pill. */
export type PaylinkStatusKind = "awaitingClaim" | "claimed" | "refunded" | "migrated" | "expired"

const PAYLINK_STATUS_LABEL: Record<PaylinkStatusKind, string> = {
  awaitingClaim: "Unclaimed",
  claimed: "Claimed",
  refunded: "Refunded",
  migrated: "Migrated",
  expired: "Expired",
}

/**
 * Derive the paylink's display state from persisted row fields + the local clock
 * (no RPC), so it renders correctly offline. `refunded` is checked before
 * `claimed`: claim and refund share one nullifier, and the reconciler is the
 * primary guard against a self-refund being marked `isClaimed` — this ordering is
 * defense-in-depth so a refunded row can never read as "Claimed". `migrated` ranks
 * below both (a row the v4-era reconciler already flagged keeps its truthful label)
 * and above `expired` = unclaimed past `untilClaimable`.
 */
export function paylinkStatusFor(tx: PaylinkTransaction, nowSec: number): PaylinkStatusKind {
  if (tx.isRefunded) return "refunded"
  if (tx.isClaimed) return "claimed"
  if (tx.isMigrated) return "migrated"
  if (tx.untilClaimable != null && tx.untilClaimable < nowSec) return "expired"
  return "awaitingClaim"
}

/**
 * Build the share-sheet payload for a paylink transaction that already
 * lives in `TransactionStorage`. Mirrors the post-creation
 * `successDetailFor` helper in `SendFundsLinkNative.tsx`, but derives
 * fields from stored data instead of creation-time inputs so the user
 * can re-open the share sheet from the transaction history.
 *
 * Also carries the creator-side refund eligibility (computed synchronously
 * from cheap row fields via `paylinkRefundEligibility`) so the detail sheet
 * can render an enabled/disabled "Reclaim funds" CTA without an async decode.
 *
 * Returns `null` if the row predates the feature and lacks `paylink`
 * (the claim URL). Callers leave the DTO's `paylink` field undefined
 * for those rows, which falls back to the generic transfer layout on
 * the SwiftUI side.
 */
export function buildPaylinkHistoryDetail(
  tx: PaylinkTransaction,
  amountFormatted: string,
  counterparty: string,
  senderHandle: string | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
): NativeSendFundsLinkSuccessDetail | null {
  if (!tx.paylink) return null

  const eligibility = paylinkRefundEligibility(tx, nowSec)
  const status = paylinkStatusFor(tx, nowSec)

  return {
    claimURL: tx.paylink,
    claimURLSuffix: "(...)",
    claimMethod: claimMethodForFlavor(tx.flavor),
    claimableBy: tx.to ?? "",
    amountFormatted,
    // Notes are display-only at creation time and not persisted on the tx
    // row, so a re-opened history detail has none.
    note: "",
    counterparty: senderHandle ?? counterparty,
    createdOn: new Date(tx.timestamp).toLocaleString(),
    // No expiry-duration is stored on the row; the status string carries the
    // lifecycle state instead.
    expiryDuration: "",
    expirationStatus: PAYLINK_STATUS_LABEL[status],
    paylinkStatus: status,
    refundEligible: eligibility.eligible,
    refundLabel: eligibility.eligible ? RECLAIM_FUNDS_LABEL : undefined,
    refundDisabledReason: eligibility.eligible
      ? undefined
      : refundDisabledReasonFor(eligibility.reason, tx),
  }
}

function refundDisabledReasonFor(
  reason: PaylinkRefundIneligibleReason | undefined,
  tx: PaylinkTransaction,
): string {
  switch (reason) {
    case "within-window":
      return `Refund available after ${untilDateLabel(tx)}`
    case "claimed":
      return "Already claimed"
    case "refunded":
      return "Already refunded"
    case "migrated":
      return "Migrated to the new network"
    case "unavailable":
    default:
      return "Refund unavailable for this paylink"
  }
}

function untilDateLabel(tx: PaylinkTransaction): string {
  if (tx.untilClaimable == null) return "the claim window"
  return new Date(tx.untilClaimable * 1000).toLocaleString()
}

function claimMethodForFlavor(flavor: PaylinkTransaction["flavor"]): string {
  switch (flavor) {
    case "email":
      return "Email"
    case "zk":
      return "zkPassport verified"
    case "direct":
    default:
      return "Anyone with the link"
  }
}
