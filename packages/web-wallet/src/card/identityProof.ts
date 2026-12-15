import { WalletError } from "@obsidion/core/errors"

/**
 * The identity proof bound to an application hash. The zkPassport proof is not built here. With
 * `VITE_CARD_DEV_IDENTITY=true` the wallet sends a marked stand-in that only a development Card API
 * accepts; without it the application stops with `card.notReady`.
 */
export function identityProof(devIdentity: boolean): (applicationHash: string) => Promise<string> {
  return async (applicationHash) => {
    if (!devIdentity) throw new WalletError("card.notReady", "The identity proof is not built")
    return `dev-unverified:${applicationHash}`
  }
}
