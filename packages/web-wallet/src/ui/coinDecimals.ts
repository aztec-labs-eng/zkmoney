import { groupedCents } from "./groupedCents"

const FINE: ReadonlySet<string> = new Set(["ETH", "WETH", "BTC", "WBTC", "CBBTC", "TBTC"])

/** The decimals a coin's amounts show: 5 for ETH and BTC coins, 2 for stablecoins. */
export function displayDecimals(symbol: string): number {
  return FINE.has(symbol.toUpperCase()) ? 5 : 2
}

/** `23.94 USDC` / `0.01234 ETH`: a token amount to its coin's display decimals, grouped. */
export function coinFigure(display: string, symbol: string): string {
  const places = displayDecimals(symbol)
  const n = Number(display)
  if (places === 2 || !Number.isFinite(n)) return `${groupedCents(display) ?? display} ${symbol}`
  const least = 10 ** -places
  if (n > 0 && n < least / 2) return `<${least.toFixed(places)} ${symbol}`
  return `${n.toLocaleString("en-US", { maximumFractionDigits: places })} ${symbol}`
}
