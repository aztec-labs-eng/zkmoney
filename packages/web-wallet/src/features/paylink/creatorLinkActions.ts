/**
 * Which recovery a creator's own paylink row offers in the activity detail modal.
 *
 * Both recoveries spend the escrow's single nullifier, so at most one is ever on offer and neither
 * survives a claim: `cancel` is the grace refund (`refund_pre_claim`, `now < fromClaimable`, offered
 * only while `canCancelAt` says a proof can still land inside the window), `reclaim` is the
 * post-expiry refund (`refund_post_claim`, `now > untilClaimable`). While the claim window is open
 * the recipient can claim and the creator cannot refund.
 *
 * The window arithmetic and every material/lifecycle guard come from front-core's shared
 * `isPaylinkWithinGracePeriod` / `paylinkRefundEligibility`.
 */
import { isPaylinkWithinGracePeriod, paylinkRefundEligibility } from "@obsidion/front-core"
import type { PaylinkStatusKind, PaylinkTransaction } from "@obsidion/front-core"
import { canCancelAt } from "./claimWindow"

export type CreatorLinkAction = "reclaim" | "cancel"

/** Statuses that still hold spendable escrow; anything else has already consumed the nullifier. */
export function paylinkStatusIsUnspent(status: PaylinkStatusKind): boolean {
  return status === "awaitingClaim" || status === "expired"
}

export function creatorLinkAction(
  row: PaylinkTransaction,
  opts: {
    /** Chain-tip seconds where readable — the contract checks block time at inclusion. */
    nowSec: number
    /** The modal's on-open status refresh, folded over the row's own flags. */
    liveStatus: PaylinkStatusKind
    /** The account this session acts as, or undefined before it is known. */
    account?: string
  },
): CreatorLinkAction | null {
  if (!paylinkStatusIsUnspent(opts.liveStatus)) return null
  // A known account that isn't the row's creator can't authorize the escrow's spend. An unknown one
  // can't contradict the row's own stamp, and these rows are this device's.
  if (opts.account && row.obsidionAccountAddress && row.obsidionAccountAddress !== opts.account) {
    return null
  }
  if (row.flavor !== "email" && row.flavor !== "direct") return null
  const { eligible } = paylinkRefundEligibility(row, opts.nowSec)
  if (isPaylinkWithinGracePeriod(row, opts.nowSec)) {
    return eligible && canCancelAt(row.fromClaimable!, opts.nowSec) ? "cancel" : null
  }
  if (eligible) return "reclaim"
  return null
}
