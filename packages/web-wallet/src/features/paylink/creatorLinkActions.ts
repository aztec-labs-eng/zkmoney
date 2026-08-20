/**
 * Which recovery a creator's own paylink row offers in the activity detail modal.
 *
 * Both recoveries spend the escrow's single nullifier, so at most one is ever on offer and neither
 * survives a claim: `reclaim` returns an email link's escrow once its claim window has closed
 * (`refund_post_claim`), `cancel` takes a direct link's escrow back while the window is still open
 * (a claim paid to the creator's own account). A direct link past its window has no recovery at all
 * — its refund is bound to `msg_sender` and so cannot ride the sponsored rail.
 *
 * The window arithmetic and every material/lifecycle guard come from front-core's shared
 * `paylinkRefundEligibility`, whose `within-window` verdict is exactly the cancel window.
 */
import { paylinkRefundEligibility } from "@obsidion/front-core"
import type { PaylinkStatusKind, PaylinkTransaction } from "@obsidion/front-core"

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
  const { eligible, reason } = paylinkRefundEligibility(row, opts.nowSec)
  // Web deposits open immediately (`fromClaimable: 0`), so "outside the window" means expired.
  if (row.flavor === "email") return eligible ? "reclaim" : null
  if (row.flavor === "direct") return reason === "within-window" ? "cancel" : null
  return null
}
