import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { computeSiloedPrivateInitializationNullifier } from "@aztec-labs/stdlib/hash"
import { loadCardVaultArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import {
  deriveVaultKeys,
  vaultInstance,
  type VaultConfig,
} from "../../../src/services/card/vaultKeys.js"
import {
  scanVaults,
  type VaultScanNode,
  type VaultVersion,
} from "../../../src/services/card/vaultRecovery.js"

const MSK = new Fr(0x0123456789abcdef0123456789abcdefn)
const address = (n: bigint) => new AztecAddress(new Fr(n))
const configOf = (n: bigint): VaultConfig => ({
  token: address(0x1111n),
  pca: address(n),
  registry: address(0x3333n),
  unitsPerCent: 10n ** 16n,
})

/** A node whose nullifier tree holds the init nullifiers of `vaults`. */
async function nodeWith(
  vaults: { version: VaultVersion; index: number }[],
): Promise<{ node: VaultScanNode; probes: () => number }> {
  const present = new Set<string>()
  for (const { version, index } of vaults) {
    const instance = await vaultInstance(
      version.artifact,
      version.config,
      await deriveVaultKeys(MSK, index),
    )
    const nullifier = await computeSiloedPrivateInitializationNullifier(
      instance.address,
      instance.initializationHash,
    )
    present.add(nullifier.toString())
  }
  let probes = 0
  return {
    probes: () => probes,
    node: {
      findLeavesIndexes: async (_block: unknown, _tree: unknown, leaves: Fr[]) => {
        probes += leaves.length
        return leaves.map((leaf) =>
          present.has(leaf.toString()) ? { data: leaf, l2BlockNumber: 42 } : undefined,
        )
      },
    } as unknown as VaultScanNode,
  }
}

describe("scanVaults", () => {
  it("finds every Vault across a gap and across releases, and stops after the gap", async () => {
    const artifact = await loadCardVaultArtifact()
    const v1: VaultVersion = { id: "r1", artifact, config: configOf(0x2222n) }
    const v2: VaultVersion = { id: "r2", artifact, config: configOf(0x4444n) }
    const { node, probes } = await nodeWith([
      { version: v1, index: 0 },
      { version: v2, index: 2 },
      { version: v1, index: 2 },
    ])
    const found = await scanVaults({ node, masterSecret: MSK, versions: [v1, v2] })
    expect(found.map((f) => [f.index, f.version.id])).toEqual([
      [0, "r1"],
      [2, "r1"],
      [2, "r2"],
    ])
    expect(found.every((f) => f.l2BlockNumber === 42)).toBe(true)
    // Indexes 0 to 5: three empty ones after index 2, two releases each.
    expect(probes()).toBe(12)
  })

  it("finds nothing for an account with no Vault", async () => {
    const artifact = await loadCardVaultArtifact()
    const version: VaultVersion = { id: "r1", artifact, config: configOf(0x2222n) }
    const { node, probes } = await nodeWith([])
    expect(await scanVaults({ node, masterSecret: MSK, versions: [version] })).toEqual([])
    expect(probes()).toBe(3)
  })

  it("returns the keys that recompute the Vault's address", async () => {
    const artifact = await loadCardVaultArtifact()
    const version: VaultVersion = { id: "r1", artifact, config: configOf(0x2222n) }
    const { node } = await nodeWith([{ version, index: 1 }])
    const [vault] = await scanVaults({ node, masterSecret: MSK, versions: [version], gap: 5 })
    expect(vault!.index).toBe(1)
    const again = await vaultInstance(artifact, version.config, vault!.keys)
    expect(again.address.equals(vault!.instance.address)).toBe(true)
  })
})
