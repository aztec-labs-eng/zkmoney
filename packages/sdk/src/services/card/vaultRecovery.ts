import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import {
  deriveVaultKeys,
  MAX_VAULT_INDEXES,
  vaultInstance,
  type VaultConfig,
  type VaultKeyMaterial,
} from "./vaultKeys.js"

/**
 * One release of the Vault: its artifact and canonical config. The wallet keeps an append-only list of
 * them. A release that changes the class or the config adds an entry and never removes one, so a
 * Vault made under an older release stays findable (design 6).
 */
export interface VaultVersion {
  id: string
  artifact: ContractArtifact
  config: VaultConfig
}

export interface FoundVault {
  index: number
  version: VaultVersion
  instance: ContractInstanceWithAddress
  keys: VaultKeyMaterial
  /** The L2 block that initialized it. */
  l2BlockNumber: number
}

export type VaultScanNode = Pick<AztecNode, "findLeavesIndexes">

/** How many unused indexes in a row end a scan. A failed create leaves a hole of one, so 3 is safe. */
export const SCAN_GAP = 3

/**
 * Finds the Vaults of an account from its master secret alone. For each index it computes the address
 * under each release and probes the private initialization nullifier, which is public tree data.
 * Stops when `gap` indexes in a row have no Vault under any release.
 */
export async function scanVaults(args: {
  node: VaultScanNode
  masterSecret: Fr
  versions: readonly VaultVersion[]
  gap?: number
  maxIndexes?: number
}): Promise<FoundVault[]> {
  const gap = args.gap ?? SCAN_GAP
  const max = args.maxIndexes ?? MAX_VAULT_INDEXES
  const found: FoundVault[] = []
  let misses = 0
  for (let index = 0; index < max && misses < gap; index++) {
    const keys = await deriveVaultKeys(args.masterSecret, index)
    const candidates = await Promise.all(
      args.versions.map(async (version) => ({
        version,
        instance: await vaultInstance(version.artifact, version.config, keys),
      })),
    )
    const nullifiers = await Promise.all(
      candidates.map(({ instance }) =>
        computeSiloedPrivateInitializationNullifier(instance.address, instance.initializationHash),
      ),
    )
    const leaves = await args.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, nullifiers)
    let hit = false
    for (const [i, leaf] of leaves.entries()) {
      if (leaf?.data === undefined) continue
      const { version, instance } = candidates[i]!
      found.push({ index, version, instance, keys, l2BlockNumber: Number(leaf.l2BlockNumber) })
      hit = true
    }
    misses = hit ? 0 : misses + 1
  }
  return found
}
