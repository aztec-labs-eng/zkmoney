/** Sandbox-free: the nullifier-tree read is stubbed; two escrow compiles stand in for two releases. */
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "@obsidion/contracts"
import { deriveDeterministicPaylinkKeys } from "./paylinkKeys.js"
import { scanPaylinkEscrows } from "./paylinkRecovery.js"

const masterSecret = new Fr(0x1234n)
const flavor = DEFAULT_CONTRACTS.paylinkDirect
const newest = {
  artifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
  interfaceId: "paylink-direct-v3",
}
const older = {
  artifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail),
  interfaceId: "paylink-direct-v2",
}

async function initNullifier(escrow: typeof newest, day: number, n: number): Promise<string> {
  const keys = await deriveDeterministicPaylinkKeys(masterSecret, day, n, flavor)
  const instance = await getContractInstanceFromInstantiationParams(escrow.artifact, {
    salt: new Fr(0n),
    publicKeys: keys.publicKeys,
  })
  return (
    await computeSiloedPrivateInitializationNullifier(instance.address, instance.initializationHash)
  ).toString()
}

function nodeWith(initialized: Map<string, number>) {
  return {
    findLeavesIndexes: vi.fn(async (_b: unknown, _t: unknown, nullifiers: Fr[]) =>
      nullifiers.map((nf) => {
        const block = initialized.get(nf.toString())
        return block === undefined ? undefined : { data: 1n, l2BlockNumber: block }
      }),
    ),
    getBlock: vi.fn(),
  }
}

describe("scanPaylinkEscrows", () => {
  it("finds escrows of every version in one window and tags each hit with its interface", async () => {
    const day = 20700
    const initialized = new Map([
      [await initNullifier(older, day, 0), 10],
      [await initNullifier(newest, day, 1), 20],
    ])
    const node = nodeWith(initialized)
    const hits = await scanPaylinkEscrows({
      node: node as never,
      escrows: [newest, older],
      flavor,
      masterSecret,
      fromDay: day,
      toDay: day,
      noncesPerDay: 3,
    })
    expect(hits.map((h) => [h.n, h.escrowInterfaceId, h.l2BlockNumber])).toEqual([
      [1, "paylink-direct-v3", 20],
      [0, "paylink-direct-v2", 10],
    ])
  })

  it("costs one batched read per day across every version and returns nothing on an empty window", async () => {
    const node = nodeWith(new Map())
    const hits = await scanPaylinkEscrows({
      node: node as never,
      escrows: [newest, older],
      flavor,
      masterSecret,
      fromDay: 20700,
      toDay: 20701,
      noncesPerDay: 2,
    })
    expect(hits).toEqual([])
    expect(node.findLeavesIndexes).toHaveBeenCalledTimes(2)
    expect(node.findLeavesIndexes.mock.calls[0]![2]).toHaveLength(4)
  })
})
