/** The card ports of a Page whose profile names the card services. */
import {
  fixed,
  httpCardholderService,
  SANDBOX_KYC_PROOF,
  unavailableCardIdentity,
  unavailableCardVaults,
  type CardPorts,
} from "@obsidion/front-core"
import type { CardConfig } from "../config/env"

/**
 * The HTTP adapter over the card services. The vault calls are not built yet, so the vault port
 * refuses each call. A sandbox profile's zkPassport step gives the proof its false KYC verifier
 * accepts; any other profile has no zkPassport step yet.
 */
export function httpCardPorts(card: CardConfig, caller: () => string | undefined): CardPorts {
  return {
    cardholder: fixed(
      "cardholder",
      httpCardholderService(card, { fetch: (input, init) => fetch(input, init), caller }),
    ),
    vaults: fixed("cardVaults", unavailableCardVaults()),
    identity: fixed(
      "cardIdentity",
      card.sandbox ? { proof: async () => SANDBOX_KYC_PROOF } : unavailableCardIdentity(),
    ),
  }
}
