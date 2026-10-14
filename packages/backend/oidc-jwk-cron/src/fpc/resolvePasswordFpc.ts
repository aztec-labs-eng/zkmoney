/**
 * Shared, fail-closed resolution of the PasswordFPC for OIDC fee payment.
 *
 * The cron and its operator scripts validate `FPC_PASSWORD`, look up the deployed PasswordFPC
 * address from the registry, register it on their PXE so `fee_entrypoint_private` resolves during
 * simulation, and obtain the `{ address, password }` source used to build a
 * `PasswordFPCPaymentMethod` per transaction.
 */

import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import { assertFpcPassword } from "@obsidion/service-runtime/secrets/assertFpcPassword"

/** The PasswordFPC fee source threaded to the JWK cron. */
export interface PasswordFpcSource {
  address: AztecAddress
  password: string
}

/** Minimal structural dependencies implemented by the real ContractService, AztecNode, and PXE. */
export interface PasswordFpcResolverDeps {
  contractService: {
    getContractAddress(name: ContractName): Promise<AztecAddress | undefined>
    getArtifactForContract(
      name: ContractName,
      knownAddress?: AztecAddress,
    ): Promise<ContractArtifact>
  }
  node: { getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined> }
  pxe: {
    registerContractClass(artifact: ContractArtifact): Promise<void>
    registerContract(instance: ContractInstanceWithAddress): Promise<unknown>
  }
}

/**
 * Validate the password, resolve + register the PasswordFPC, and return its fee source.
 * Throws rather than returning a SponsorFPC fallback on every failure.
 */
export async function resolvePasswordFpc(
  deps: PasswordFpcResolverDeps,
  password: string | undefined,
): Promise<PasswordFpcSource> {
  const validated = assertFpcPassword(password)

  const address = await deps.contractService.getContractAddress(DEFAULT_CONTRACTS.passwordFPC)
  if (!address) {
    throw new Error(
      "PasswordFPC not found in the registry — run deploy Step D4 to provision it before paying fees via the PasswordFPC",
    )
  }

  const artifact = await deps.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.passwordFPC,
    address,
  )
  const instance = await deps.node.getContract(address)
  if (!instance) {
    throw new Error(`PasswordFPC ${address.toString()} in registry not found on-chain`)
  }

  await deps.pxe.registerContractClass(artifact)
  await deps.pxe.registerContract(instance)

  return { address, password: validated }
}
