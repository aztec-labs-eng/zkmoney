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
 * About how many minutes a deposit takes on a network: the L1's, `l1Minutes` from the rollup's
 * slot grid, plus the bridge's `etaMinutes` for a `bridged` network. Undefined while `l1Minutes`
 * is unread, which shows no estimate.
 */
export const addMoneyNetworkMinutes = (
  bridged: { etaMinutes: number } | undefined,
  l1Minutes: number | undefined,
): number | undefined =>
  l1Minutes === undefined ? undefined : l1Minutes + (bridged?.etaMinutes ?? 0)
