import { describe, expect, it, vi } from "vitest"
import { parseGwei, type Address, type PublicClient } from "viem"
import { estimateL1OperationFeeValues } from "@oxide/oxide-client/l1_operation_quote.js"
import {
  goldTipToken,
  quoteGoldReleaseTip,
  readGoldPricePortal,
  readGoldUsdPrice,
} from "../../src/oxide/goldPrice.js"
import { readTipPrices, tipQuote, withTipMargin } from "../../src/oxide/tipQuote.js"

const NOW = 1_800_000_000n
const PRICE = "0x0000000000000000000000000000000000001d01" as Address
const PORTAL = "0x0000000000000000000000000000000000000a01" as Address
const SUBSIDY = "0x0000000000000000000000000000000000005b01" as Address
const ETH_FEED = "0x000000000000000000000000000000000000feed" as Address
// With oxide's capped priority fee, gas costs 10 gwei.
const BLOCK = { number: 7n, baseFeePerGas: parseGwei("9.9"), timestamp: NOW }
const RELEASE_GAS = 200_000n
const XAU_USD = 4_000n * 10n ** 18n

function fakeClient({ usdPerToken = XAU_USD } = {}) {
  return {
    getBlock: vi.fn(async () => BLOCK),
    estimateMaxPriorityFeePerGas: vi.fn(async () => parseGwei("1")),
    readContract: vi.fn(
      async ({ address, functionName }: { address: string; functionName: string }) => {
        if (address === PRICE && functionName === "usdPerToken") return [usdPerToken, NOW - 3_600n]
        if (address === PRICE && functionName === "PORTAL") return PORTAL
        if (address === SUBSIDY && functionName === "PRICE_FEED") return ETH_FEED
        if (address === SUBSIDY && functionName === "modeledTxGas") return RELEASE_GAS
        // $3,000 per ETH from the subsidy's feed.
        if (address === ETH_FEED && functionName === "latestRoundData")
          return [1n, 3_000n * 10n ** 8n, 0n, NOW, 1n]
        throw new Error(`unexpected ${functionName} on ${address}`)
      },
    ),
  }
}

describe("goldPrice", () => {
  it("reads one whole token's USD price and the Portal it prices", async () => {
    const client = fakeClient() as unknown as PublicClient
    expect(await readGoldUsdPrice(client, PRICE)).toEqual({
      usdPerToken: XAU_USD,
      updatedAt: NOW - 3_600n,
    })
    expect(await readGoldPricePortal(client, PRICE)).toBe(PORTAL)
  })

  it("prices a gold tip in the token's 6 decimals at its USD price", async () => {
    const c = fakeClient() as unknown as PublicClient
    const prices = await readTipPrices(c, {
      eth: { feed: ETH_FEED },
      token: goldTipToken(PRICE, 6),
    })
    // 1M gas at 10 gwei is 0.01 ETH: $30, or 0.0075 of a $4,000 ounce.
    const tip = tipQuote(prices, {
      gasToCover: 1_000_000n,
      block: BLOCK,
      feeValues: await estimateL1OperationFeeValues(c),
    })
    expect(tip).toBe(7_500n)
  })

  it("quotes a release tip for the modeled release gas, with the margin and no subsidy", async () => {
    const quote = await quoteGoldReleaseTip(fakeClient() as unknown as PublicClient, {
      withdrawalSubsidy: SUBSIDY,
      price: PRICE,
      decimals: 6,
    })
    expect(quote.gasUsed).toBe(RELEASE_GAS)
    expect(quote.minPayout).toBeGreaterThan(0n)
    expect(quote.relayerTip).toBe(withTipMargin(quote.minPayout))
    // Half the gold price doubles the tip, give or take the rounding up.
    const cheaper = await quoteGoldReleaseTip(
      fakeClient({ usdPerToken: XAU_USD / 2n }) as unknown as PublicClient,
      { withdrawalSubsidy: SUBSIDY, price: PRICE, decimals: 6 },
    )
    expect(cheaper.minPayout - 2n * quote.minPayout).toBeLessThanOrEqual(1n)
  })

  it("fails when the price contract refuses a stale answer", async () => {
    const client = fakeClient()
    client.readContract.mockRejectedValueOnce(new Error("GoldUsdPrice__StalePrice"))
    await expect(readGoldUsdPrice(client as unknown as PublicClient, PRICE)).rejects.toThrow(
      /Stale/,
    )
  })
})
