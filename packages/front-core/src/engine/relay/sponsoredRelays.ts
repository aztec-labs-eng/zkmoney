/**
 * A relay deployment's sponsor, registered in a wallet's PXE. The page builds one registration per
 * wallet and deployment, and every flow that requests a relay takes it from the page's chain.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { OxideRelay } from "@obsidion/core/types"
import {
  getRelayLedgerArtifact,
  getRelaySponsorArtifact,
  registerSponsoredRelay,
  type ObsidionWallet,
  type SponsoredRelay,
} from "@obsidion/sdk"
import type { PublicClient } from "viem"

/** The loaders of the relay contracts' artifacts. */
export interface RelayArtifacts {
  sponsor: () => Promise<ContractArtifact>
  ledger: () => Promise<ContractArtifact>
}

/**
 * The pinned RelaySponsor and RelayLedger artifacts: the one place the wallet names them. A
 * deployment whose contracts are of another class fails its registration in the PXE.
 */
export const relayArtifacts: RelayArtifacts = {
  sponsor: getRelaySponsorArtifact,
  ledger: getRelayLedgerArtifact,
}

/** The sponsored relay of `relay`'s contracts in `wallet`'s PXE, for requests that `user` pays for. */
export type SponsoredRelays = (
  wallet: ObsidionWallet,
  relay: Pick<OxideRelay, "sponsor" | "ledger">,
  user: AztecAddress,
) => Promise<SponsoredRelay>

/**
 * Registers each wallet's relay contracts once: later asks reuse the registration under their own
 * `user`. A registration that fails is made again by the next ask.
 */
export function sponsoredRelays(
  client: () => PublicClient,
  artifacts: RelayArtifacts = relayArtifacts,
  register: typeof registerSponsoredRelay = registerSponsoredRelay,
): SponsoredRelays {
  const registered = new WeakMap<ObsidionWallet, Map<string, Promise<SponsoredRelay>>>()
  return async (wallet, relay, user) => {
    const ofWallet = registered.get(wallet) ?? new Map<string, Promise<SponsoredRelay>>()
    registered.set(wallet, ofWallet)
    const key = `${relay.sponsor}:${relay.ledger}`.toLowerCase()
    let pending = ofWallet.get(key)
    if (!pending) {
      const made = register(wallet, relay, artifacts, user, client())
      made.catch(() => {
        if (ofWallet.get(key) === made) ofWallet.delete(key)
      })
      ofWallet.set(key, made)
      pending = made
    }
    return { ...(await pending), user }
  }
}
