import type { CardFlowDeps } from "@obsidion/wallet-features/flows/card/cardFlow"

/**
 * The deps of the card flow for the current session. The session does not yet hand over the account secret, a
 * passkey signature over the binding digest, the Vault host (artifact, PXE and deploy) or the gateway URL, so this
 * returns nothing and the route shows that the card is unavailable. `CARD-NOTES.md` lists what each dep needs.
 */
export function useCardFlowDeps(): CardFlowDeps | undefined {
  return undefined
}
