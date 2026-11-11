import { useSession } from "../../session/session"
import { useFreshAddressAvailable } from "./freshAddressAvailability"
import { transakRamp } from "./transak"

/** Why a fiat provider can or can't take a withdrawal on this deployment. */
export type FiatProviderStatus = "available" | "mainnetOnly" | "testnetOnly" | "unavailable"

export interface FiatProviders {
  peer: FiatProviderStatus
  transak: FiatProviderStatus
}

/**
 * Peer runs only on Base mainnet, and a fresh-address withdrawal funds its sale. The Transak demo is
 * staging, which would send real funds to a test address on mainnet. `undefined` until the manifest
 * answers.
 */
export function useFiatProviders(): FiatProviders | undefined {
  const fresh = useFreshAddressAvailable()
  const mainnet = useSession().page.config.l1ChainId === 1
  if (fresh === undefined) return undefined
  return {
    peer: !mainnet ? "mainnetOnly" : fresh ? "available" : "unavailable",
    transak: transakRamp ? "available" : mainnet ? "testnetOnly" : "unavailable",
  }
}
