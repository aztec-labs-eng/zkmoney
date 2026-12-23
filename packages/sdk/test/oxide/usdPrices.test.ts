import { describe, expect, it, vi } from "vitest"
import type { Address, PublicClient } from "viem"
import { ETH_USD_FEED_DECIMALS } from "@obsidion/app-client/eth_usd_price_feed.js"
import { PAR_TOKEN_PRICE } from "@obsidion/app-client/partial_epoch_proof_profit.js"
import {
  ethUsdFeedOf,
  readEthUsd,
  readTipPrices,
  type TipTokenPrice,
} from "../../src/oxide/usdPrices.js"
import { withMulticall } from "../utils/withMulticall.js"

const NOW = 1_800_000_000n
const ETH_FEED = ethUsdFeedOf({ chainId: 1n }).toLowerCase()
const TOKEN_FEED = "0x000000000000000000000000000000000000feed" as Address
const usd = (dollars: bigint) => dollars * 10n ** ETH_USD_FEED_DECIMALS
const FED: TipTokenPrice = { kind: "feed", feed: TOKEN_FEED, decimals: 18 }

function fakeClient({
  usdPerEth = usd(3000n),
  usdPerToken = usd(2n),
  feedDecimals = 8,
  updatedAt = NOW,
  tokenUpdatedAt = NOW,
} = {}) {
  return withMulticall({
    getBlock: vi.fn(async () => ({ timestamp: NOW })),
    readContract: vi.fn(
      async ({ address, functionName }: { address: string; functionName: string }) => {
        if (functionName === "decimals") return feedDecimals
        return address.toLowerCase() === ETH_FEED
          ? [1n, usdPerEth, 0n, updatedAt, 1n]
          : [1n, usdPerToken, 0n, tokenUpdatedAt, 1n]
      },
    ),
  }) as unknown as PublicClient
}

describe("readTipPrices", () => {
  it("values a dollar token at par beside the chain's ETH/USD answer", async () => {
    expect(await readTipPrices(fakeClient(), { eth: { chainId: 1n } })).toEqual({
      usdPerEth: usd(3000n),
      token: PAR_TOKEN_PRICE,
    })
  })

  it("values a fed token at its feed's answer, in 18 decimals and the token's own units", async () => {
    const { token } = await readTipPrices(fakeClient(), { eth: { chainId: 1n }, token: FED })
    expect(token).toEqual({ usdPerToken: 2n * 10n ** 18n, decimals: 18 })
  })

  it("reads the feed a contract names instead of the chain's", async () => {
    const prices = await readTipPrices(fakeClient({ usdPerToken: usd(2000n) }), {
      eth: { feed: TOKEN_FEED },
    })
    expect(prices.usdPerEth).toBe(usd(2000n))
  })

  it.each([
    { name: "a stale ETH/USD feed", client: { updatedAt: NOW - 2n * 60n * 60n }, error: /stale/ },
    {
      name: "a stale token feed",
      client: { tokenUpdatedAt: NOW - 2n * 60n * 60n },
      error: /stale/,
    },
    {
      name: "a token feed that does not answer with 8 decimals",
      client: { feedDecimals: 18 },
      error: /18 decimals/,
    },
  ])("refuses $name", async ({ client, error }) => {
    await expect(
      readTipPrices(fakeClient(client), { eth: { chainId: 1n }, token: FED }),
    ).rejects.toThrow(error)
  })
})

describe("readEthUsd", () => {
  it("answers the chain's feed, and refuses a stale one", async () => {
    expect(await readEthUsd(fakeClient(), 1n)).toBe(usd(3000n))
    await expect(readEthUsd(fakeClient({ updatedAt: NOW - 2n * 60n * 60n }), 1n)).rejects.toThrow(
      /stale/,
    )
  })
})
