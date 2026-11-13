import { ETH_USD_MAX_PRICE_AGE_SECONDS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import type { PriceSource } from "@obsidion/core/oxide"
import { describe, expect, it } from "vitest"
import { priceTipToken, readAssetUsd, readAssetUsdAt } from "../../../src/oxide/holdings/price.js"
import type { PriceClient } from "../../../src/oxide/holdings/price.js"

const NOW = 1_800_000_000n
const BTC_USD: PriceSource = {
  kind: "chainlink",
  feed: "0xf4030086522a5beea4988f8ca5b36dbc97bee88c",
}
// $69,045.37 at the feed's 8 decimals.
const ANSWER = 6_904_537_000_000n

function feedClient({ answer = ANSWER, updatedAt = NOW, feedDecimals = 8 } = {}): PriceClient {
  const read = async ({ functionName }: { functionName: string }) =>
    functionName === "decimals" ? feedDecimals : [1n, answer, 0n, updatedAt, 1n]
  return {
    readContract: read,
    getBlock: async () => ({ timestamp: NOW }),
  } as unknown as PriceClient
}

describe("readAssetUsd", () => {
  it.each([
    { token: "WBTC", decimals: 8 },
    { token: "WETH", decimals: 18 },
  ])("prices a whole $token at the feed's answer in 18 decimals", async ({ decimals }) => {
    expect(await readAssetUsd(feedClient(), BTC_USD, decimals)).toEqual({
      usdPerToken: 69_045_370_000_000_000_000_000n,
      decimals,
    })
  })

  it.each([
    { case: "a stale answer", feed: { updatedAt: NOW - ETH_USD_MAX_PRICE_AGE_SECONDS - 1n } },
    { case: "a zero answer", feed: { answer: 0n } },
    { case: "a negative answer", feed: { answer: -1n } },
    { case: "a feed that does not answer in 8 decimals", feed: { feedDecimals: 18 } },
  ])("refuses $case as move.priceUnread", async ({ feed }) => {
    await expect(readAssetUsd(feedClient(feed), BTC_USD, 8)).rejects.toMatchObject({
      code: "move.priceUnread",
    })
  })
})

describe("readAssetUsdAt", () => {
  const PAST = 20_000_000n
  // At `PAST` the feed answers `answer` from a round two days old; at the latest block, `ANSWER`.
  const atBlock = (answer: bigint) =>
    ({
      readContract: async ({
        functionName,
        blockNumber,
      }: {
        functionName: string
        blockNumber?: bigint
      }) => {
        if (functionName === "decimals") return 8
        return blockNumber === PAST
          ? [1n, answer, 0n, NOW - 2n * 86_400n, 1n]
          : [2n, ANSWER, 0n, NOW, 2n]
      },
    } as unknown as PriceClient)

  it("prices a whole asset at the answer the feed gave at that block, however old", async () => {
    expect(await readAssetUsdAt(atBlock(6_500_000_000_000n), BTC_USD, 8, PAST)).toEqual({
      usdPerToken: 65_000n * 10n ** 18n,
      decimals: 8,
    })
  })

  it("refuses a non-positive answer at that block as move.priceUnread", async () => {
    await expect(readAssetUsdAt(atBlock(0n), BTC_USD, 8, PAST)).rejects.toMatchObject({
      code: "move.priceUnread",
    })
  })
})

describe("priceTipToken", () => {
  it("values the tip token at the checksummed feed, in the token's decimals", () => {
    expect(priceTipToken(BTC_USD, 8)).toEqual({
      kind: "feed",
      feed: "0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c",
      decimals: 8,
    })
  })
})
