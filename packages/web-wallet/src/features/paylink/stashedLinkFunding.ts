import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { latestChainSeconds } from "./chainTime"
import { peekClaimStash, type TicketSignupStash } from "./claimStash"
import { withExpiry } from "./claimWindow"
import { fetchGoldenTicketOffer } from "./goldenTicketOffer"
import { seededLink } from "./linkStatus"
import { linkVoucherUses, type PaylinkExitDeps } from "./paylinkExit"
import { viewLink } from "./sponsoredPaylink"
import { ticketSignupCommitted } from "./ticketContinuation"
import { linkBaseUnits, linkTicketEligibility } from "./ticketThreshold"

/** What the link stashed on this tab can pay for an ordinary signup's new account. */
export interface StashedLinkFunding {
  fragment: string
  /** The note, base units, when a read found it: the activation's deposit is priced off it. */
  amount?: bigint
  /** The marker for the link's golden ticket, when it is on offer and the note is not below its
   *  threshold. The redeem checks the threshold again before spending. */
  ticket: TicketSignupStash | null
}

/**
 * Null unless the link is open and its voucher can pay the claim batch, which every funding claim
 * needs: also when a registration on this browser already names the link, and when a read fails.
 * The link is then claimed on Home after an ordinary signup.
 */
export async function stashedLinkFunding(
  deps: Pick<PaylinkExitDeps, "wallet" | "contractService">,
): Promise<StashedLinkFunding | null> {
  const fragment = peekClaimStash()
  if (!fragment || ticketSignupCommitted(fragment)) return null
  try {
    const [fresh, chainNow] = await Promise.all([
      viewLink(deps, fragment),
      latestChainSeconds(deps.wallet.node),
    ])
    // A read that missed the note keeps this tab's earlier read of it, as the link page does.
    const seeded = seededLink(fragment)
    const link = withExpiry(
      fresh.claimableFrom == null
        ? {
            ...fresh,
            amount: seeded.amount,
            claimableFrom: seeded.claimableFrom,
            claimableUntil: seeded.claimableUntil,
          }
        : fresh,
      chainNow,
    )
    if (link.status !== "unclaimed") return null
    if ((await linkVoucherUses(deps, fragment, link.tokenAddress)) < 1) return null
    const offer = await fetchGoldenTicketOffer().catch(() => null)
    const amount = linkBaseUnits(link.amount, tokenDecimalsForNetwork(getConfig().network))
    const ticketable = !!offer && linkTicketEligibility(offer, amount, true) !== "below_threshold"
    return {
      fragment,
      ...(amount !== undefined ? { amount: BigInt(amount) } : {}),
      ticket:
        offer && ticketable
          ? {
              fragment,
              threshold: offer.threshold,
              schedule: offer.schedule,
              ...(amount !== undefined ? { amount } : {}),
              ...(link.memo ? { memo: link.memo } : {}),
              ...(link.claimableFrom != null ? { claimableFrom: link.claimableFrom } : {}),
              ...(link.claimableUntil != null ? { claimableUntil: link.claimableUntil } : {}),
              ...(link.tokenAddress ? { tokenAddress: link.tokenAddress } : {}),
              ...(link.txHash ? { txHash: link.txHash } : {}),
            }
          : null,
    }
  } catch {
    return null
  }
}
