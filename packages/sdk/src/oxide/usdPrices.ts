/** The USD prices that turn an L1 gas cost into a token amount: ETH's, which pays the gas, and the token's own. */
import {
  ETH_USD_FEED_DECIMALS,
  priceFeedForChainId,
  readUsdPerEth,
} from "@obsidion/app-client/eth_usd_price_feed.js"
import {
  PAR_TOKEN_PRICE,
  type PortalTokenPrice,
} from "@obsidion/app-client/partial_epoch_proof_profit.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Address, PublicClient } from "viem"

/** How a tip token is valued in USD. */
export type TipTokenPrice =
  /** A fixed price: one USD per whole token for a dollar-pegged token. */
  | { kind: "fixed"; price: PortalTokenPrice }
  /**
   * A Chainlink token/USD feed with `ETH_USD_FEED_DECIMALS` decimals that answers at least hourly: `readUsdPerEth`
   * refuses an older answer.
   */
  | { kind: "feed"; feed: Address; decimals: number }

/** An 18-dec dollar token such as DAI. */
export const PAR_TIP_TOKEN: TipTokenPrice = { kind: "fixed", price: PAR_TOKEN_PRICE }

/** Where the ETH/USD price comes from: the chain's canonical feed, or one a contract names. */
export type EthUsdSource = { chainId: bigint } | { feed: Address }

type FeedReader = Parameters<typeof readUsdPerEth>[0]
type TipPriceReader = FeedReader & Pick<PublicClient, "readContract">

/** ETH's price in USD, `ETH_USD_FEED_DECIMALS` decimals, from `chainId`'s pinned feed; throws when stale. */
export function readEthUsd(client: FeedReader, chainId: bigint): Promise<bigint> {
  return readUsdPerEth(client, EthAddress.fromString(ethUsdFeedOf({ chainId })))
}

export { ETH_USD_FEED_DECIMALS }

export function ethUsdFeedOf(source: EthUsdSource): Address {
  return "feed" in source
    ? source.feed
    : (priceFeedForChainId(source.chainId).toString() as Address)
}

const FEED_DECIMALS_ABI = [
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
] as const

const FEED_TO_USD = 10n ** (18n - ETH_USD_FEED_DECIMALS)

/** USD per whole token, 18 decimals. Throws on a stale or non-positive feed answer. */
async function readTokenPrice(
  client: TipPriceReader,
  token: TipTokenPrice,
): Promise<PortalTokenPrice> {
  switch (token.kind) {
    case "fixed":
      return token.price
    case "feed": {
      const [feedDecimals, answer] = await Promise.all([
        client.readContract({
          address: token.feed,
          abi: FEED_DECIMALS_ABI,
          functionName: "decimals",
        }),
        readUsdPerEth(client, EthAddress.fromString(token.feed)),
      ])
      if (BigInt(feedDecimals) !== ETH_USD_FEED_DECIMALS)
        throw new Error(
          `price feed ${token.feed} answers with ${feedDecimals} decimals, not ${ETH_USD_FEED_DECIMALS}`,
        )
      return { usdPerToken: answer * FEED_TO_USD, decimals: token.decimals }
    }
  }
}

export interface TipPrices {
  /** ETH/USD feed answer, `ETH_USD_FEED_DECIMALS` decimals. */
  usdPerEth: bigint
  token: PortalTokenPrice
}

export async function readTipPrices(
  client: TipPriceReader,
  args: { eth: EthUsdSource; token?: TipTokenPrice },
): Promise<TipPrices> {
  const [usdPerEth, token] = await Promise.all([
    readUsdPerEth(client, EthAddress.fromString(ethUsdFeedOf(args.eth))),
    readTokenPrice(client, args.token ?? PAR_TIP_TOKEN),
  ])
  return { usdPerEth, token }
}
