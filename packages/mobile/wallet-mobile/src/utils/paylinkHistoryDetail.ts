import {
  paylinkRefundEligibility,
  type PaylinkTransaction,
  type PaylinkRefundIneligibleReason,
} from "@obsidion/front-core"
import type { NativeSendFundsLinkSuccessDetail } from "../../modules/native-ui"

/** CTA label for an eligible creator-side refund (grace + expired). */
export const RECLAIM_FUNDS_LABEL = "Reclaim funds"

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

  return {
    claimURL: tx.paylink,
    claimURLSuffix: "(...)",
    claimMethod: claimMethodForFlavor(tx.flavor),
    claimableBy: tx.to ?? "",
    amountFormatted,
    counterparty: senderHandle ?? counterparty,
    createdOn: new Date(tx.timestamp).toLocaleString(),
    expirationStatus: expirationStatusFor(tx),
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

function expirationStatusFor(tx: PaylinkTransaction): string {
  if (tx.isClaimed) return "Claimed"
  if (tx.isRefunded) return "Refunded"
  return "Awaiting claim"
}
