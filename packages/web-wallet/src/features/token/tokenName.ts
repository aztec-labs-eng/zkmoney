const NAMES: Record<string, string> = {
  DAI: "Dai",
  USDC: "USD Coin",
  USDT: "Tether USD",
  ETH: "Ether",
}

/** A token's full name, or its symbol where the wallet has none. */
export const tokenName = (symbol: string): string => NAMES[symbol] ?? symbol
