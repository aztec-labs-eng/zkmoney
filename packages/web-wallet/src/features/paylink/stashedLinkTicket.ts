import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { peekClaimStash, type TicketSignupStash } from "./claimStash"
import { fetchGoldenTicketOffer } from "./goldenTicketOffer"
import { seededLink } from "./linkStatus"
import { linkVoucherUses, type PaylinkExitDeps } from "./paylinkExit"
import { ticketSignupCommitted } from "./ticketContinuation"
import { linkBaseUnits, linkTicketEligibility } from "./ticketThreshold"

/**
 * The ticket marker for the link stashed on this tab, when an ordinary signup's new passkey may
 * take its ticket: the visitor page's test, a live offer, a voucher to pay the claim and a note at
 * the threshold. A note this tab never read is left to the redeem, which checks the threshold
 * before spending. Null when a registration on this browser already bought with the link's ticket,
 * and when a read fails: the link is then claimed on Home after an ordinary signup.
 */
export async function stashedLinkTicket(
  deps: Pick<PaylinkExitDeps, "wallet" | "contractService">,
): Promise<TicketSignupStash | null> {
  const fragment = peekClaimStash()
  if (!fragment || ticketSignupCommitted(fragment)) return null
  try {
    const offer = await fetchGoldenTicketOffer()
    if (!offer) return null
    const link = seededLink(fragment)
    const amount = linkBaseUnits(link.amount, tokenDecimalsForNetwork(getConfig().network))
    if (linkTicketEligibility(offer, amount, true) === "below_threshold") return null
    if ((await linkVoucherUses(deps, fragment, link.tokenAddress)) < 1) return null
    return {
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
  } catch {
    return null
  }
}
