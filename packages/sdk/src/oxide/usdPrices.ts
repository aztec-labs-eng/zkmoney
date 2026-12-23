/** ETH's price in USD, which turns an L1 gas cost into dollars. */
import {
  ETH_USD_FEED_DECIMALS,
  priceFeedForChainId,
  readUsdPerEth,
} from "@obsidion/app-client/eth_usd_price_feed.js"

export { ETH_USD_FEED_DECIMALS }

/** ETH's price in USD, `ETH_USD_FEED_DECIMALS` decimals, from `chainId`'s pinned feed; throws when stale. */
export function readEthUsd(
  client: Parameters<typeof readUsdPerEth>[0],
  chainId: bigint,
): Promise<bigint> {
  return readUsdPerEth(client, priceFeedForChainId(chainId))
}
