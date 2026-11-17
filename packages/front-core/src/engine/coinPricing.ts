/** How a picker row prices its coin: a nominal $1, the ETH feed, or not at all. */
export type CoinPricing = "nominal" | "eth" | undefined

/** The coins the ETH feed prices: ETH and its wrapped form, on any chain. */
const ETH_PRICED: ReadonlySet<string> = new Set(["ETH", "WETH"])

/**
 * A row's pricing. The L1 deposit coins are valued at a nominal $1, as the bridge sheet reads them;
 * ETH and WETH take the ETH feed's price; anything else, such as another chain's gas coin, has none.
 */
export const coinPricing = (coins: readonly { symbol: string }[], symbol: string): CoinPricing =>
  coins.some((c) => c.symbol === symbol) ? "nominal" : ETH_PRICED.has(symbol) ? "eth" : undefined
