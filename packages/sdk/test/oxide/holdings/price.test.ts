import { ETH_USD_MAX_PRICE_AGE_SECONDS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import type { PriceSource } from "@obsidion/core/oxide"
import { describe, expect, it } from "vitest"
import {
  priceTipToken,
  readAssetUsd,
  readAssetUsdAt,
  readHeldUsdAt,
} from "../../../src/oxide/holdings/price.js"
import type { PriceClient } from "../../../src/oxide/holdings/price.js"

const NOW = 1_800_000_000n
const BTC_USD: PriceSource = {
  kind: "chainlink",
  feed: "0xf4030086522a5beea4988f8ca5b36dbc97bee88c",
}
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"
// $69,045.37 at the feed's 8 decimals.
const ANSWER = 6_904_537_000_000n

/** A feed, and the requests made of it by name. */
function feedClient({ answer = ANSWER, updatedAt = NOW, feedDecimals = 8 } = {}): PriceClient & {
  requests: string[]
} {
  const requests: string[] = []
  const read = async ({ functionName }: { functionName: string }) => {
    requests.push(functionName)
    return functionName === "decimals" ? feedDecimals : [1n, answer, 0n, updatedAt, 1n]
  }
  return {
    requests,
    readContract: read,
    getBlock: async () => {
      requests.push("getBlock")
      return { timestamp: NOW }
    },
  } as unknown as PriceClient & { requests: string[] }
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

describe("readAssetUsd's requests", () => {
  const ETH_USD: PriceSource = {
    kind: "chainlink",
    feed: "0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419",
  }

  it("reads a feed's decimals once per client, and only its answer when given the head", async () => {
    const client = feedClient()
    const head = { timestamp: NOW }
    await readAssetUsd(client, BTC_USD, 8, head)
    await readAssetUsd(client, BTC_USD, 8, head)
    await readAssetUsd(client, ETH_USD, 18, head)
    expect(client.requests.sort()).toEqual([
      "decimals",
      "decimals",
      "latestRoundData",
      "latestRoundData",
      "latestRoundData",
    ])
  })

  it("reads the latest block when not given the head", async () => {
    const client = feedClient()
    await readAssetUsd(client, BTC_USD, 8)
    await readAssetUsd(client, BTC_USD, 8)
    expect(client.requests.filter((name) => name === "getBlock")).toHaveLength(2)
  })

  it("ages the answer against the head it is given", async () => {
    const late = { timestamp: NOW + ETH_USD_MAX_PRICE_AGE_SECONDS + 1n }
    await expect(readAssetUsd(feedClient(), BTC_USD, 8, late)).rejects.toMatchObject({
      code: "move.priceUnread",
    })
  })

  it("reads the decimals again after a failed read", async () => {
    const client = feedClient()
    const { readContract } = client
    let timeouts = 1
    client.readContract = (async (read: { functionName: string }) => {
      if (read.functionName === "decimals" && timeouts-- > 0) throw new Error("timeout")
      return readContract(read as never)
    }) as never
    await expect(readAssetUsd(client, BTC_USD, 8)).rejects.toMatchObject({
      code: "move.priceUnread",
    })
    expect(await readAssetUsd(client, BTC_USD, 8)).toMatchObject({ decimals: 8 })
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

  it("prices a spot holding's asset at that block in its decimals, and a vault not at all", async () => {
    const held = { portal: WBTC, token: WBTC, asset: WBTC }
    const spot = { path: [], price: BTC_USD, maxSlippageBps: 200n }
    const feed = atBlock(6_500_000_000_000n)
    // The asset answers 6 decimals; its feed, 8.
    const client = {
      readContract: (read: { address: string; functionName: string; blockNumber?: bigint }) =>
        read.address === WBTC ? Promise.resolve(6) : feed.readContract(read as never),
    } as unknown as PriceClient
    expect(await readHeldUsdAt(client, { held, spot }, PAST)).toEqual({
      usdPerToken: 65_000n * 10n ** 18n,
      decimals: 6,
    })
    expect(await readHeldUsdAt(client, { held }, PAST)).toBeUndefined()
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
