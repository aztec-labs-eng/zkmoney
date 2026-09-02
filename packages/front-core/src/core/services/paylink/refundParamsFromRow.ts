import { PaylinkService, type PaylinkParams } from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import type { PaylinkTransaction, Transaction } from "src/types"
import { isRefundInFlight } from "./refundInFlight"

/**
 * Reconstruct the params a creator-side refund needs from the
 * stored paylink row. The link-borne fields (`secret`, `initHash`,
 * `paylinkType`, `txHash`) are decoded from the row's persisted `paylink`; the
 * `taggingSecret` is read off the row (never in the link). Decoding the row's
 * OWN encrypted-at-rest link is creator-side and distinct from parsing an
 * external share URL, which stays recipient-only.
 *
 * Returns `null` (never throws) when the row can't yield a complete refund
 * input: missing/scrubbed `paylink`, missing `taggingSecret` (legacy rows), or
 * a malformed link/tagging secret. A `null` result drives a disabled refund CTA.
 */
export async function refundParamsFromRow(row: PaylinkTransaction): Promise<PaylinkParams | null> {
  if (!row.paylink || !row.taggingSecret) return null

  let params: PaylinkParams
  try {
    params = await PaylinkService.parsePaylinkUrl(row.paylink)
  } catch {
    return null
  }

  try {
    params.taggingSecret = Fr.fromString(row.taggingSecret)
  } catch {
    return null
  }

  return params
}

/**
 * The four deposit timestamps every create site passes, from one clock reading. Claims open after
 * `graceSec`; the creator can refund from creation until expiry, so an unclaimed link is always
 * recoverable. Past `until_claimable` the contract's expired refund branch takes over.
 */
export function paylinkWindows(nowSec: bigint, expirySec: bigint, graceSec: bigint) {
  const until_claimable = nowSec + expirySec
  return {
    from_claimable: nowSec + graceSec,
    until_claimable,
    refundable_from: nowSec,
    refundable_until: until_claimable,
  }
}

/**
 * True when `nowSec` sits inside the row's creator refund window — the contract's `in_window`
 * refund branch. Rows without a persisted window are never in it; they can only take the expired
 * branch. Pure and time-injected for deterministic use.
 */
export function isPaylinkInRefundWindow(row: PaylinkTransaction, nowSec: number): boolean {
  if (row.refundableFrom == null || row.refundableUntil == null) return false
  return row.refundableFrom <= nowSec && nowSec <= row.refundableUntil
}

export type PaylinkRefundIneligibleReason =
  | "within-window"
  | "claimed"
  | "refunded"
  | "migrated"
  | "unavailable"

export type PaylinkRefundEligibility = {
  eligible: boolean
  reason?: PaylinkRefundIneligibleReason
}

/**
 * Synchronous, cheap-field eligibility check for the creator-side refund CTA.
 * No link decode happens here — the async `refundParamsFromRow` decode runs only
 * when the user taps the CTA. Refund is eligible inside the refund window or
 * after the claim window expires, for an unclaimed, unrefunded PAY row that
 * still carries the refund material (`paylink` + `taggingSecret` + expiry).
 * CLAIM_BACK/REFUNDED rows and rows missing material are never eligible;
 * `"within-window"` means the recipient can still claim and the creator cannot
 * refund.
 */
export function paylinkRefundEligibility(
  row: PaylinkTransaction,
  nowSec: number,
): PaylinkRefundEligibility {
  if (row.emailPaymentAction !== "Pay To Email") return { eligible: false, reason: "unavailable" }
  // A failed create never escrowed funds — there is nothing to refund.
  if (row.status === "failed") return { eligible: false, reason: "unavailable" }
  if (row.isRefunded) return { eligible: false, reason: "refunded" }
  if (row.isClaimed) return { eligible: false, reason: "claimed" }
  if (row.isMigrated) return { eligible: false, reason: "migrated" }
  if (!row.paylink || !row.taggingSecret || row.untilClaimable == null) {
    return { eligible: false, reason: "unavailable" }
  }
  if (isPaylinkInRefundWindow(row, nowSec) || nowSec > row.untilClaimable) return { eligible: true }
  return { eligible: false, reason: "within-window" }
}

/**
 * Creator PAY rows whose escrow the v4->v5 migration should attempt: refund material intact AND
 * decodable, no local in-flight/migrated signal, and a create `txHash` (the spend-metadata anchor
 * and the row key). Local `isClaimed`/`isRefunded` flags are deliberately NOT trusted: a claim or
 * refund seen only in the pending chain is demoted at cutover (the portal freezes at the proven
 * checkpoint), so the exit runtime derives spentness from frozen chain state — a truly spent
 * escrow resolves to an empty unit there. The decode gate keeps a malformed-but-present link from
 * ever reaching the exit runtime — such rows are skipped with a log, never failed on. The
 * decoded params are discarded; only raw row strings cross the migration seam.
 */
export async function eligibleEscrowRows(rows: Transaction[]): Promise<PaylinkTransaction[]> {
  const out: PaylinkTransaction[] = []
  for (const tx of rows) {
    const row = tx as PaylinkTransaction
    if (row.emailPaymentAction !== "Pay To Email") continue
    if (row.isMigrated) continue
    if (!row.paylink || !row.taggingSecret || !row.txHash) continue
    if (isRefundInFlight(row.payToEmailSecret ?? "")) continue
    if ((await refundParamsFromRow(row)) === null) {
      console.warn(`[MigrationEscrow] row ${row.txHash} skipped: paylink material does not decode`)
      continue
    }
    out.push(row)
  }
  return out
}
