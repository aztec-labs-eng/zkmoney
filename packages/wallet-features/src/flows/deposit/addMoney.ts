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

/** The coins `deposit_coin_picked` names, as zkmoney-api's FORWARDED_PROPS `coin` lists them. */
const PICKED_COINS: ReadonlySet<string> = new Set(["dai", "usdc", "usdt", "eth", "weth"])

/**
 * What `deposit_coin_picked` reports for a coin picked in Add money: the coin in lower case or
 * `other`, whether it is on Ethereum, and the investing asset that takes it there, else `main`.
 */
export function coinPicked(
  pick: { chainId: number; symbol: string },
  l1ChainId: number,
  investCoins: readonly { asset: { id: string }; coin: { symbol: string } }[],
): { coin: string; network: "ethereum" | "other"; asset: string } {
  const coin = pick.symbol.toLowerCase()
  const onL1 = pick.chainId === l1ChainId
  const invested = onL1 && investCoins.find((c) => c.coin.symbol === pick.symbol)
  return {
    coin: PICKED_COINS.has(coin) ? coin : "other",
    network: onL1 ? "ethereum" : "other",
    asset: invested ? invested.asset.id : "main",
  }
}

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
