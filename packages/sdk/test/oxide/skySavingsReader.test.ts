import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import { readSkySavingsBinding, readSkySavingsValue } from "../../src/oxide/skySavingsReader"
const factory = `0x${"11".repeat(20)}` as const
const mainPortal = `0x${"22".repeat(20)}` as const
const savingsPortal = `0x${"33".repeat(20)}` as const
const dai = `0x${"44".repeat(20)}` as const
const sharesToken = `0x${"55".repeat(20)}` as const
const target = { factory, mainPortal, savingsPortal, chainId: 11155111 }
function client(overrides: Record<string, unknown> = {}): PublicClient {
  return {
    getChainId: async () => 11155111,
    getBlockNumber: async () => 100n,
    readContract: async ({
      address,
      functionName,
      blockNumber,
      args,
    }: {
      address: string
      functionName: string
      blockNumber: bigint
      args?: bigint[]
    }) => {
      expect(blockNumber).toBe(100n)
      const values = {
        DAI: dai,
        DAI_PORTAL: mainPortal,
        SUSDS: sharesToken,
        SUSDS_PORTAL: savingsPortal,
        ...overrides,
      }
      if (functionName === "UNDERLYING") return address === mainPortal ? dai : sharesToken
      if (functionName === "decimals") return overrides.decimals ?? 18
      if (functionName === "ssr") throw new Error("rate unavailable")
      if (functionName === "convertToAssets") return (args![0] * 105n) / 100n
      return values[functionName as keyof typeof values]
    },
  } as unknown as PublicClient
}
describe("Sky Savings reads", () => {
  it("rejects a factory wired to the wrong portal or share token", async () => {
    await expect(readSkySavingsBinding(client(), target)).resolves.toEqual({
      factory,
      mainPortal,
      savingsPortal,
      dai,
      sharesToken,
    })
    await expect(
      readSkySavingsBinding(client({ SUSDS_PORTAL: mainPortal }), target),
    ).rejects.toThrow(/does not connect/)
    await expect(readSkySavingsBinding(client({ SUSDS: dai }), target)).rejects.toThrow(
      /does not connect/,
    )
    await expect(readSkySavingsBinding(client({ decimals: 6 }), target)).rejects.toThrow(
      /18-decimal/,
    )
    await expect(readSkySavingsBinding(client(), { ...target, chainId: 1 })).rejects.toThrow(
      /wrong chain/,
    )
  })
  it("preserves sub-cent precision and leaves an unavailable yield unknown", async () => {
    const shares = 1000000000000000000001n
    expect(await readSkySavingsValue(client(), sharesToken, shares)).toEqual({
      valueAtomic: 1050000000000000000001n,
      sharePriceAtomic: 1050000000000000000n,
      ssrRay: undefined,
      blockNumber: 100n,
    })
  })
})
