import { PaylinkService, type PaylinkParams } from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import type { PaylinkTransaction } from "src/types"

/**
 * Reconstruct the params a creator-side refund needs from the creator's own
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
 * True when `nowSec` is before the row's claim window opens — the contract's
 * `refund_pre_claim` boundary. Rows missing `fromClaimable` (legacy) are treated
 * as already past the grace window (`false`). Pure and time-injected for
 * deterministic use.
 */
export function isPaylinkWithinGracePeriod(row: PaylinkTransaction, nowSec: number): boolean {
  return nowSec < (row.fromClaimable ?? -Infinity)
}

export type PaylinkRefundIneligibleReason = "within-window" | "claimed" | "refunded" | "unavailable"

export type PaylinkRefundEligibility = {
  eligible: boolean
  reason?: PaylinkRefundIneligibleReason
}

/**
 * Synchronous, cheap-field eligibility check for the creator-side refund CTA.
 * No link decode happens here — the async `refundParamsFromRow` decode runs only
 * when the user taps the CTA. Refund is eligible outside the claim window (grace
 * before it opens, or expired after it closes) for an unclaimed, unrefunded PAY
 * row that still carries the refund material (`paylink` + `taggingSecret` +
 * timestamps). CLAIM_BACK/REFUNDED rows and legacy rows missing material are
 * never eligible.
 */
export function paylinkRefundEligibility(
  row: PaylinkTransaction,
  nowSec: number,
): PaylinkRefundEligibility {
  if (row.emailPaymentAction !== "Pay To Email") return { eligible: false, reason: "unavailable" }
  if (row.isRefunded) return { eligible: false, reason: "refunded" }
  if (row.isClaimed) return { eligible: false, reason: "claimed" }
  if (
    !row.paylink ||
    !row.taggingSecret ||
    row.untilClaimable == null ||
    row.fromClaimable == null
  ) {
    return { eligible: false, reason: "unavailable" }
  }
  if (row.fromClaimable <= nowSec && nowSec <= row.untilClaimable) {
    return { eligible: false, reason: "within-window" }
  }
  return { eligible: true }
}
