import type { Fr } from "@aztec/foundation/curves/bn254"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { computeAppSecretKey } from "@aztec/stdlib/keys"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { PXE } from "@aztec/pxe/client/lazy"

// ---------------------------------------------------------------------------
// Export shape
// ---------------------------------------------------------------------------

export interface SupportExport {
  accountAddress: string
  tokenAddress: string

  /** App-siloed incoming viewing secret key per contract. */
  appSiloedKeys: Array<{
    contractAddress: string
    ivskApp: string
  }>

  /** Registered senders (for note discovery). */
  registeredSenders: string[]

  /** Paylink contract instances (must be registered in PXE to discover notes). */
  paylinkContracts: Array<{
    address: string
    instance: ContractInstanceWithAddress
  }>
}

// ---------------------------------------------------------------------------
// Export function
// ---------------------------------------------------------------------------

/**
 * Build a support export bundle for debugging balance discrepancies.
 *
 * Contains app-siloed viewing keys (NOT the master secret key), registered
 * senders, and paylink contract instances. This is enough for an engineer to
 * set up a PXE, discover the same notes/events, and reproduce the user's view
 * independently.
 */
export async function buildSupportExport(opts: {
  secretKey: Fr
  accountAddress: AztecAddress
  tokenAddress: AztecAddress
  pxe: PXE
  /** Additional contract addresses to derive app-siloed ivsk for (e.g. paylink contracts). */
  extraContractAddresses?: AztecAddress[]
  /** Paylink contract instances to include. */
  paylinkContracts?: Array<{ address: AztecAddress; instance: ContractInstanceWithAddress }>
}): Promise<SupportExport> {
  const ivskM = deriveMasterIncomingViewingSecretKey(opts.secretKey)

  // Derive app-siloed ivsk for token + any extra contracts
  const contractAddresses = [opts.tokenAddress, ...(opts.extraContractAddresses ?? [])]
  const appSiloedKeys = await Promise.all(
    contractAddresses.map(async (addr) => ({
      contractAddress: addr.toString(),
      ivskApp: (await computeAppSecretKey(ivskM, addr, "iv")).toString(),
    })),
  )

  // Registered senders
  const senders = await opts.pxe.getSenders()

  return {
    accountAddress: opts.accountAddress.toString(),
    tokenAddress: opts.tokenAddress.toString(),
    appSiloedKeys,
    registeredSenders: senders.map((s) => s.toString()),
    paylinkContracts: (opts.paylinkContracts ?? []).map((p) => ({
      address: p.address.toString(),
      instance: p.instance,
    })),
  }
}
