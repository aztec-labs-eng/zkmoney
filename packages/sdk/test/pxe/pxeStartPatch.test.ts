/**
 * The PXE patch's start hunks (docs/conventions/dependency-patches.md): a PXE start takes each
 * protocol contract's class from the provider, and writes no class its store already holds.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { AztecAsyncKVStore } from "@aztec-labs/kv-store"
import { openEphemeralStore } from "@aztec-labs/kv-store/lmdb-v2"
import { BundledProtocolContractsProvider } from "@aztec-labs/protocol-contracts/providers/bundle"
import { protocolContractNames } from "@aztec-labs/protocol-contracts"
import { getPXEConfig } from "@aztec-labs/pxe/config"
import { ContractStore, PXE } from "@aztec-labs/pxe/server"

const bundled = new BundledProtocolContractsProvider()

/** The names of the maps each `set` on `store` wrote to, in order. */
function recordWrites(store: AztecAsyncKVStore): string[] {
  const writes: string[] = []
  const openMap = store.openMap.bind(store)
  store.openMap = ((name: string) => {
    const map = openMap(name)
    const set = map.set.bind(map)
    map.set = (key, value) => {
      writes.push(name)
      return set(key, value)
    }
    return map
  }) as typeof store.openMap
  return writes
}

describe("PXE start", () => {
  it("stores each protocol contract under the class the provider gives", async () => {
    const store = await openEphemeralStore("pxe-start-classes")
    // Ids no artifact hashes to: a PXE that recomputed the class would store under the real one.
    const givenIds = new Map(protocolContractNames.map((name, i) => [name, new Fr(BigInt(i + 1))]))
    const pxe = await PXE.create({
      node: {
        getNodeInfo: async () => ({ l1ChainId: 1, rollupVersion: 1, realProofs: false }),
        getBlock: async () => undefined,
      } as never,
      store,
      proofCreator: {} as never,
      simulator: {} as never,
      protocolContractsProvider: {
        async getProtocolContractArtifact(name) {
          const contract = await bundled.getProtocolContractArtifact(name)
          return {
            ...contract,
            contractClass: { ...contract.contractClass, id: givenIds.get(name)! },
          }
        },
      },
      preloadedContractsProvider: { getPreloadedContracts: async () => [] },
      config: { ...getPXEConfig(), autoSync: false, proverEnabled: false },
    })
    try {
      const contracts = new ContractStore(store)
      for (const name of protocolContractNames) {
        const { artifact } = await bundled.getProtocolContractArtifact(name)
        expect((await contracts.getContractArtifact(givenIds.get(name)!))?.name).toBe(artifact.name)
      }
    } finally {
      await pxe.stop()
      await store.delete()
    }
  })

  it("writes no class a reopened store already holds", async () => {
    const store = await openEphemeralStore("pxe-start-reopen")
    const { artifact } = await bundled.getProtocolContractArtifact("FeeJuice")
    const id = await new ContractStore(store).addContractArtifact(artifact)
    const writes = recordWrites(store)

    const reopened = new ContractStore(store)
    expect(await reopened.addContractArtifact(artifact)).toEqual(id)
    expect(writes).toEqual([])
    expect((await reopened.getContractArtifact(id))?.name).toBe(artifact.name)
    await store.delete()
  })
})
