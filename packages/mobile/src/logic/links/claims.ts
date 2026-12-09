import type { LinkClaim } from "@obsidion/mobile-engine/protocol"
import type { EngineStore } from "../engineClient/engineClient"
import { onWallet, paymentSince, type EnginePayment } from "../payment/payment.ts"
import type { Links } from "./links"

/**
 * Hands the claim sheet's claim to Wallet once its passkey answered, as a send's sheet does, and
 * drops its link once the claim is over. The page stops a claim whose link it drops, so a carried
 * link stays until a block has the claim or another payment starts. A failed claim keeps it, for
 * Try again.
 */
export function followClaims(
  claims: EngineStore<LinkClaim | undefined>,
  payment: EngineStore<EnginePayment>,
  links: Pick<Links, "get" | "subscribe" | "carry" | "close">,
): void {
  /** When the shown link was last seen with no claim under way: an earlier payment began before. */
  let idle: { id: string; at: number } | undefined
  const follow = () => {
    const shown = links.get()
    if (!shown) return
    const last = payment.get()
    if (shown.carried) {
      if (last?.kind !== "claimPaylink" || (last.step === "settled" && last.inBlock))
        links.close(shown.id)
      return
    }
    const view = claims.get()
    const state = view?.id === shown.id ? view.claim?.state : undefined
    if (!state || state === "failed" || idle?.id !== shown.id) {
      idle = { id: shown.id, at: Date.now() }
      return
    }
    const ours = paymentSince(last, idle.at)
    // The page can still call a claim sent once its payment failed, so Try again shows the sheet.
    if (ours?.kind === "claimPaylink" && ours.step !== "failed" && onWallet(ours))
      links.carry(shown.id)
  }
  links.subscribe(follow)
  claims.subscribe(follow)
  payment.subscribe(follow)
}
