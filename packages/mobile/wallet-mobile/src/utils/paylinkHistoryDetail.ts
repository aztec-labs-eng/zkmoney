import type { PaylinkTransaction } from "@obsidion/front-core"
import type { NativeSendFundsLinkSuccessDetail } from "../../modules/native-ui"

/**
 * Build the share-sheet payload for a paylink transaction that already
 * lives in `TransactionStorage`. Mirrors the post-creation
 * `successDetailFor` helper in `SendFundsLinkNative.tsx`, but derives
 * fields from stored data instead of creation-time inputs so the user
 * can re-open the share sheet from the transaction history.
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
): NativeSendFundsLinkSuccessDetail | null {
  if (!tx.paylink) return null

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
    expirationStatus: expirationStatusFor(tx),
  }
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
