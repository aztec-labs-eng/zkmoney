import { describe, expect, it, vi } from "vitest"
import { parseGwei, type Address, type PublicClient } from "viem"
import {
  ETH_USD_FEED_DECIMALS,
  ETH_USD_MAX_PRICE_AGE_SECONDS,
  weiToUSD,
} from "@oxide/oxide-client/eth_usd_price_feed.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  WEI_PER_ETH,
  estimateL1OperationFeeValues,
  gasCostAtQuotePrice,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import { BRIDGE_SWAP_GAS, quoteBridgeSwapTip } from "../../src/oxide/bridgeSwap.js"
import { PAR_TIP_TOKEN, type TipTokenPrice } from "../../src/oxide/tipQuote.js"

const FEED = "0x000000000000000000000000000000000000feed" as Address
const NOW = 1_800_000_000n
const BASE_FEE = parseGwei("10")
const PRIORITY_FEE = parseGwei("1")
const ETH_USD = 3000n * 10n ** ETH_USD_FEED_DECIMALS
const FEES = await estimateL1OperationFeeValues({
  getBlock: async () => ({ baseFeePerGas: BASE_FEE }),
  estimateMaxPriorityFeePerGas: async () => PRIORITY_FEE,
} as unknown as PublicClient)

function fakeClient({ feedUpdatedAt = NOW } = {}) {
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "latestRoundData":
          return [0n, ETH_USD, 0n, feedUpdatedAt, 0n]
        case "decimals":
          return Number(ETH_USD_FEED_DECIMALS)
        default:
          throw new Error(`unexpected read ${functionName}`)
      }
    }),
    getBlock: vi.fn(async () => ({ number: 7n, baseFeePerGas: BASE_FEE, timestamp: NOW })),
    estimateMaxPriorityFeePerGas: vi.fn(async () => PRIORITY_FEE),
  }
}

const tip = (token: TipTokenPrice, client = fakeClient()) =>
  quoteBridgeSwapTip(client as unknown as PublicClient, { ethUsdFeed: FEED, token })

describe("quoteBridgeSwapTip", () => {
  it("offers the relayer's floor for the swap's gas with the wallet's margin, in a dollar token", async () => {
    const minPayout = gasCostAtQuotePrice(
      BRIDGE_SWAP_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
      { number: 7n, baseFeePerGas: BASE_FEE },
      FEES,
      weiToUSD(WEI_PER_ETH, ETH_USD),
    )

    const quote = await tip(PAR_TIP_TOKEN)

    expect(quote.minPayout).toBe(minPayout)
    expect(quote.relayerTip).toBe((minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / 10_000n)
    expect(quote.gasUsed).toBe(BRIDGE_SWAP_GAS)
  })

  it("prices a WETH tip at the ETH price, so it pays the gas in wei", async () => {
    const quote = await tip({ kind: "feed", feed: FEED, decimals: 18 })

    expect(quote.minPayout).toBe(
      gasCostAtQuotePrice(
        BRIDGE_SWAP_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
        { number: 7n, baseFeePerGas: BASE_FEE },
        FEES,
        WEI_PER_ETH,
      ),
    )
  })

  it("refuses a stale ETH/USD answer", async () => {
    await expect(
      tip(PAR_TIP_TOKEN, fakeClient({ feedUpdatedAt: NOW - ETH_USD_MAX_PRICE_AGE_SECONDS - 1n })),
    ).rejects.toThrow(/stale/)
  })
})
