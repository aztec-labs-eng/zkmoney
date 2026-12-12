import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadVaultArtifact } from "@obsidion/contracts"
import { describe, expect, it, vi } from "vitest"
import { deriveCardKeys } from "../../src/card/cardKeys.js"
import {
  type CardProgram,
  cardVaultOf,
  deployedVaults,
  findCardVaults,
  serializeVaultKeys,
} from "../../src/card/cardVault.js"

const MSK = new Fr(0x1234567890abcdefn)
const A = `0x${"0a".repeat(32)}`
const program: CardProgram = {
  token: `0x${"01".repeat(32)}`,
  cardConfig: `0x${"02".repeat(32)}`,
  settlementAccount: `0x${"03".repeat(32)}`,
  rateCap: 10_000n,
  capsTxn: 1_000n,
  capsDay: 2_000n,
}

// Each Vault address hashes a contract class, which is slow on a loaded host.
vi.setConfig({ testTimeout: 120_000 })

describe("card Vault address", () => {
  it("is a function of the MSK, the index and the program alone", async () => {
    const artifact = await loadVaultArtifact()
    const keys = await deriveCardKeys(MSK, 0)
    const a = await cardVaultOf(artifact, keys, program)
    const again = await cardVaultOf(artifact, await deriveCardKeys(MSK, 0), program)
    expect(again.instance.address.toString()).toBe(a.instance.address.toString())
    expect(a.instance.deployer.isZero()).toBe(true)
    const other = await cardVaultOf(artifact, keys, { ...program, rateCap: 10_001n })
    expect(other.instance.address.toString()).not.toBe(a.instance.address.toString())
    const next = await cardVaultOf(artifact, await deriveCardKeys(MSK, 1), program)
    expect(next.instance.address.toString()).not.toBe(a.instance.address.toString())
  })

  it("serializes the keys the Vault Manager takes", async () => {
    const artifact = await loadVaultArtifact()
    const vault = await cardVaultOf(artifact, await deriveCardKeys(MSK, 0), program)
    const sent = await serializeVaultKeys(vault)
    expect(sent.address).toBe(vault.instance.address.toString())
    expect(Object.keys(sent).sort()).toEqual(
      ["address", "fallbackPk", "instance", "ivsk", "msgPk", "nhk", "ovsk", "tsk"].sort(),
    )
  })

  it("finds each deployed Vault by its initialization nullifier", async () => {
    const artifact = await loadVaultArtifact()
    const vaults = await Promise.all(
      [0, 1, 2].map(async (i) => cardVaultOf(artifact, await deriveCardKeys(MSK, i), program)),
    )
    // The node knows only the Vault of index 1: it answers a leaf for the nullifier it holds.
    const { computeSiloedPrivateInitializationNullifier } = await import("@aztec-labs/stdlib/hash")
    const held = await computeSiloedPrivateInitializationNullifier(
      vaults[1]!.instance.address,
      vaults[1]!.instance.initializationHash,
    )
    const node = {
      findLeavesIndexes: async (_block: unknown, _tree: unknown, leaves: Fr[]) =>
        leaves.map((l) => (l.equals(held) ? { data: 1n } : undefined)),
    }
    expect(await deployedVaults(node as never, vaults)).toEqual([false, true, false])
    const found = await findCardVaults(node as never, artifact, MSK, [program])
    expect(found.filter((v) => v.deployed).map((v) => v.keys.index)).toEqual([1])
    expect(found).toHaveLength(8)
    void A
  })
})
