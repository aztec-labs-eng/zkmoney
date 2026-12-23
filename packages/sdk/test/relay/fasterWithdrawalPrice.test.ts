import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"

import { quoteWithdrawalProverTip } from "../../src/relay/fasterWithdrawalPrice.js"
import { withMulticall } from "../utils/withMulticall.js"

const NOW = 1_800_000_000n
const GAS_PRICE = 10n * 10n ** 9n
const USD_PER_ETH = 2_500n * 10n ** 8n
const cents = (n: bigint) => n * 10n ** 16n

function client({ updatedAt = NOW - 60n }: { updatedAt?: bigint } = {}) {
  // The ETH/USD feed's reads.
  const readContract = async (read: { address: string; functionName: string }) => {
    if (read.functionName === "latestRoundData") return [1n, USD_PER_ETH, 0n, updatedAt, 1n]
    if (read.functionName === "decimals") return 8
    throw new Error(`unexpected read ${read.functionName} on ${read.address}`)
  }
  return withMulticall({
    readContract,
    getGasPrice: vi.fn(async () => GAS_PRICE),
    getBlock: vi.fn(async () => ({ timestamp: NOW })),
  }) as unknown as PublicClient
}

describe("quoteWithdrawalProverTip", () => {
  it("quotes a proof of the burn's checkpoints at half over the gas price it reads, up to a whole cent", async () => {
    // A proof of one checkpoint and the claim of its tip are 1,727,000 gas: $64.7625 at 15 gwei.
    expect(await quoteWithdrawalProverTip(client(), { chainId: 1n, checkpointCount: 1n })).toEqual({
      proverTip: cents(6_477n),
      gasPriceWei: GAS_PRICE,
      usdPerEth: USD_PER_ETH,
    })
    // Each further checkpoint is 37,000 gas more: $91.125 for twenty.
    const later = await quoteWithdrawalProverTip(client(), { chainId: 1n, checkpointCount: 20n })
    expect(later.proverTip).toBe(cents(9_113n))
  })

  it("refuses a stale price feed", async () => {
    const stale = client({ updatedAt: NOW - 2n * 60n * 60n })
    await expect(
      quoteWithdrawalProverTip(stale, { chainId: 1n, checkpointCount: 1n }),
    ).rejects.toThrow(/stale/)
  })
})
