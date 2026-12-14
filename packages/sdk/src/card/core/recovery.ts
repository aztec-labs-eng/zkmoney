// Recovery: the wallet finds each Vault from the account secret alone, by scanning Vault indices. No Labs service
// takes part (user FR 21, system FR 121).
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { type VaultConstants, type VaultHandle, vaultHandleOf } from "./vault.js"

export type FoundVault = { handle: VaultHandle; balance: bigint }

export const DEFAULT_GAP = 3
export const DEFAULT_MAX_INDEX = 20

/**
 * Walks Vault indices from 0. A Vault counts as found when `probe` says that it is deployed or holds tokens. The scan
 * stops after `gap` indices in a row with nothing, or at `maxIndex`.
 */
export async function findVaults(
  deps: {
    artifact: ContractArtifact
    constants: VaultConstants
    /** Whether the Vault is deployed, and its token balance in base units through the wallet's PXE. */
    probe(handle: VaultHandle): Promise<{ deployed: boolean; balance: bigint }>
  },
  msk: Fr,
  options: { gap?: number; maxIndex?: number; signal?: AbortSignal } = {},
): Promise<FoundVault[]> {
  const gap = options.gap ?? DEFAULT_GAP
  const maxIndex = options.maxIndex ?? DEFAULT_MAX_INDEX
  const found: FoundVault[] = []
  let empty = 0
  for (let index = 0; index <= maxIndex && empty < gap; index++) {
    options.signal?.throwIfAborted()
    const handle = await vaultHandleOf(deps.artifact, deps.constants, msk, index)
    const { deployed, balance } = await deps.probe(handle)
    if (deployed || balance > 0n) {
      found.push({ handle, balance })
      empty = 0
    } else {
      empty++
    }
  }
  return found
}
