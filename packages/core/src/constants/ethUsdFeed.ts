/** The canonical Chainlink ETH/USD proxy of each L1 chain, by chain ID. */
export const ETH_USD_FEED_BY_CHAIN_ID: Readonly<Record<string, `0x${string}`>> = {
  "1": "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419",
  "11155111": "0x694AA1769357215DE4FAC081bf1f309aDC325306",
}

/**
 * The age past which a feed's answer is stale: its 1h heartbeat plus 5 minutes for the round to land.
 * The same value as `EthUsdMinOutLib.MAX_PRICE_AGE`: a smaller one refuses to price an answer that the
 * contracts accept.
 */
export const ETH_USD_MAX_PRICE_AGE_SECONDS = 65n * 60n
