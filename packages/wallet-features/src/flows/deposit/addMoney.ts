/** The order Add money lists its tokens in, as E1.2 draws them; others follow in their own order. */
const TOKEN_ORDER = ["USDC", "USDT", "DAI", "ETH"]

const rank = (symbol: string) => {
  const at = TOKEN_ORDER.indexOf(symbol.toUpperCase())
  return at === -1 ? TOKEN_ORDER.length : at
}

/** Add money's one flat token list: USDC, USDT, DAI, ETH, then any other token as given. */
export const orderAddMoneyTokens = <T extends { symbol: string }>(tokens: readonly T[]): T[] =>
  tokens
    .map((token, at) => ({ token, at }))
    .sort((a, b) => rank(a.token.symbol) - rank(b.token.symbol) || a.at - b.at)
    .map(({ token }) => token)

/**
 * About how long a deposit on network `chainId` takes, in seconds: the L1's from the rollup's slot
 * grid, `l1Minutes`. Undefined for a network with no estimate, which shows none.
 */
export const addMoneyNetworkSeconds = (
  chainId: number,
  l1ChainId: number,
  l1Minutes: number | undefined,
): number | undefined =>
  chainId === l1ChainId && l1Minutes !== undefined ? l1Minutes * 60 : undefined
