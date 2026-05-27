/**
 * Shared, fail-closed resolution of the PasswordFPC for backend fee payment.
 *
 * The bridge-relayer (`createRelayerBackend`) and the email-registry JWK cron both need to, on
 * testnet+: validate `FPC_PASSWORD`, look up the deployed PasswordFPC address from the registry,
 * register it on their PXE so `fee_entrypoint_private` resolves during simulation, and obtain the
 * `{ address, password }` source used to build a `PasswordFPCPaymentMethod` per transaction.
 *
 * This was duplicated in both callers; extracting it keeps the fail-closed semantics in one place
 * and makes the three failure branches unit-testable without standing up a real PXE. It throws on
 * every failure — callers decide how to surface it (the relayer aborts startup, the cron exits).
 */

import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { ContractName } from "@obsidion/core/types"
import { DEFAULT_CONTRACTS } from "@obsidion/sdk"
import { assertFpcPassword } from "../secrets/assertFpcPassword.js"

/** The PasswordFPC fee source threaded to BridgeService → L2Claimer (and the JWK cron). */
export interface PasswordFpcSource {
  address: AztecAddress
  password: string
}

/**
 * Minimal structural dependencies so this is trivially mockable in unit tests. The real
 * `ContractService`, `AztecNode`, and `PXE` all satisfy these shapes.
 */
export interface PasswordFpcResolverDeps {
  contractService: {
    getContractAddress(name: ContractName): Promise<AztecAddress | undefined>
    getArtifactForContract(name: ContractName): Promise<ContractArtifact>
  }
  node: { getContract(address: AztecAddress): Promise<ContractInstanceWithAddress | undefined> }
  pxe: {
    registerContract(args: {
      instance: ContractInstanceWithAddress
      artifact?: ContractArtifact
    }): Promise<void>
  }
}

/**
 * Validate the password, resolve + register the PasswordFPC, and return its fee source.
 * Throws (never returns a SponsorFPC fallback) on: invalid/missing password, address absent from
 * the registry, or the registered address not being present on-chain.
 */
export async function resolvePasswordFpc(
  deps: PasswordFpcResolverDeps,
  password: string | undefined,
): Promise<PasswordFpcSource> {
  // assertFpcPassword rejects missing / empty / "REPLACE" / over-length / non-ASCII values.
  const validated = assertFpcPassword(password)

  const address = await deps.contractService.getContractAddress(DEFAULT_CONTRACTS.passwordFPC)
  if (!address) {
    throw new Error(
      "PasswordFPC not found in the registry — run deploy Step D3 to provision it before paying fees via the PasswordFPC",
    )
  }

  const artifact = await deps.contractService.getArtifactForContract(DEFAULT_CONTRACTS.passwordFPC)
  const instance = await deps.node.getContract(address)
  if (!instance) {
    throw new Error(`PasswordFPC ${address.toString()} in registry not found on-chain`)
  }

  // Register on the PXE so claim / JWK-sync simulation can resolve fee_entrypoint_private.
  await deps.pxe.registerContract({ instance, artifact })

  return { address, password: validated }
}
