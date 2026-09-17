import { describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import {
  deploymentScanRange,
  findBlockAtTime,
} from "../../src/oxide/deploymentScanRange"

const GENESIS_SEC = 1_700_000_000n
const BLOCK_SEC = 12n

const at = (block: bigint) => Number(GENESIS_SEC + block * BLOCK_SEC)
const iso = (block: bigint) => new Date(at(block) * 1000).toISOString()

function chain(head = 25_000n) {
  const getBlock = vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({
    timestamp: GENESIS_SEC + blockNumber * BLOCK_SEC,
  }))
  const getBlockNumber = vi.fn(async () => head)
  return { client: { getBlock, getBlockNumber } as unknown as PublicClient, getBlock }
}

const tuple = (over: Partial<OxideEnvTuple> = {}): OxideEnvTuple =>
  ({
    portal: "0x" + "aa".repeat(20),
    deployedAt: iso(12_000n),
    timestamp: iso(24_000n),
    ...over,
  } as OxideEnvTuple)

describe("findBlockAtTime", () => {
  it.each([0n, 1n, 12_000n, 24_999n, 25_000n])(
    "finds the first block at or after a timestamp landing on block %s",
    async (block) => {
      const { client } = chain()
      await expect(findBlockAtTime(client, at(block), 25_000n)).resolves.toBe(block)
    },
  )

  it("returns the first block after a timestamp that falls between two blocks", async () => {
    const { client } = chain()
    await expect(findBlockAtTime(client, at(500n) - 1, 25_000n)).resolves.toBe(500n)
  })

  it("costs about log2(head) header reads and never reads state", async () => {
    const { client, getBlock } = chain()
    await findBlockAtTime(client, at(11_650_462n), 11_670_012n)
    expect(getBlock.mock.calls.length).toBeLessThanOrEqual(26)
  })

  it("throws when no header can be read, rather than guessing a window", async () => {
    const client = {
      getBlock: async () => Promise.reject(new Error("pruned history unavailable")),
    } as unknown as PublicClient
    await expect(findBlockAtTime(client, at(10n), 25_000n)).rejects.toThrow(/pruned history/)
  })

  it("throws when one midpoint read fails, rather than moving the bound past it", async () => {
    const { client, getBlock } = chain()
    getBlock.mockImplementationOnce(async ({ blockNumber }: { blockNumber: bigint }) => ({
      timestamp: GENESIS_SEC + blockNumber * BLOCK_SEC,
    }))
    getBlock.mockImplementationOnce(async () => Promise.reject(new Error("rate limited")))
    await expect(findBlockAtTime(client, at(10n), 25_000n)).rejects.toThrow(/rate limited/)
  })

  it("throws when the head is older than the target", async () => {
    const { client } = chain()
    await expect(findBlockAtTime(client, at(30_000n), 25_000n)).rejects.toThrow(/head/)
  })
})

describe("deploymentScanRange", () => {
  it("starts at the deployment's deployedAt, not at its updatedAt", async () => {
    const { client } = chain()
    await expect(deploymentScanRange(client, tuple(), 25_000n)).resolves.toEqual({
      fromBlock: 12_000n,
      toBlock: 25_000n,
    })
  })

  it("reads the head itself when the caller has none", async () => {
    const { client } = chain()
    await expect(deploymentScanRange(client, tuple())).resolves.toMatchObject({
      toBlock: 25_000n,
    })
  })

  it("searches once per client and deployment", async () => {
    const { client, getBlock } = chain()
    await deploymentScanRange(client, tuple(), 25_000n)
    const afterFirst = getBlock.mock.calls.length
    await deploymentScanRange(client, tuple(), 25_000n)
    expect(getBlock.mock.calls.length).toBe(afterFirst)
  })

  it("does not cache a failed search", async () => {
    const { client, getBlock } = chain()
    getBlock.mockImplementationOnce(async () => Promise.reject(new Error("rate limited")))
    await expect(deploymentScanRange(client, tuple(), 25_000n)).rejects.toThrow(/rate limited/)
    await expect(deploymentScanRange(client, tuple(), 25_000n)).resolves.toMatchObject({
      fromBlock: 12_000n,
    })
  })
})
