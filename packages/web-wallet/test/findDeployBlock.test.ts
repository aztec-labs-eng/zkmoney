import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { findDeployBlock } from "../src/features/migration/findDeployBlock"

const ADDRESS = "0x" + "aa".repeat(20)

function clientDeployedAt(deployBlock: bigint) {
  const getCode = vi.fn(async ({ blockNumber }: { address: string; blockNumber: bigint }) =>
    blockNumber >= deployBlock ? "0x6001" : undefined,
  )
  return { client: { getCode } as unknown as PublicClient, getCode }
}

describe("findDeployBlock", () => {
  it.each([0n, 1n, 12_000n, 24_999n, 25_000n])(
    "finds the first block with code when the contract was deployed at %s",
    async (deployBlock) => {
      const { client } = clientDeployedAt(deployBlock)
      await expect(findDeployBlock(client, ADDRESS, 25_000n)).resolves.toBe(deployBlock)
    },
  )

  it("costs about log2(head) eth_getCode reads", async () => {
    const { client, getCode } = clientDeployedAt(12_000n)
    await findDeployBlock(client, ADDRESS, 11_660_000n)
    expect(getCode.mock.calls.length).toBeLessThanOrEqual(25)
    expect(getCode.mock.calls.every(([arg]) => arg.address === ADDRESS)).toBe(true)
  })

  it("throws when the contract has no code at head", async () => {
    const { client } = clientDeployedAt(30_000n)
    await expect(findDeployBlock(client, ADDRESS, 25_000n)).rejects.toThrow(/no code/)
  })

  it("rejects when the client rejects", async () => {
    const client = { getCode: async () => Promise.reject(new Error("archive state unavailable")) }
    await expect(
      findDeployBlock(client as unknown as PublicClient, ADDRESS, 25_000n),
    ).rejects.toThrow(/archive/)
  })
})
