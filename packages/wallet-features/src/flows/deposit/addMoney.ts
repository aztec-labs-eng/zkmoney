const TOKEN_ORDER = ["USDC", "USDT", "DAI", "ETH"]

const rank = (symbol: string) => {
  const at = TOKEN_ORDER.indexOf(symbol.toUpperCase())
  return at === -1 ? TOKEN_ORDER.length : at
}

export const orderAddMoneyTokens = <T extends { symbol: string }>(tokens: readonly T[]): T[] =>
  tokens
    .map((token, at) => ({ token, at }))
    .sort((a, b) => rank(a.token.symbol) - rank(b.token.symbol) || a.at - b.at)
    .map(({ token }) => token)

const PICKED_COINS: ReadonlySet<string> = new Set(["dai", "usdc", "usdt", "eth", "weth"])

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

export const addMoneyNetworkMinutes = (
  bridged: { etaMinutes: number } | undefined,
  l1Minutes: number | undefined,
): number | undefined =>
  l1Minutes === undefined ? undefined : l1Minutes + (bridged?.etaMinutes ?? 0)
