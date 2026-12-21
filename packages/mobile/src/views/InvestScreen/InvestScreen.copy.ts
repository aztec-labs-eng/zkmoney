/**
 * The Investments words the app draws itself, as the web's Invest page has them. The rest come from
 * wallet-features' InvestScreen copy, which the web shares.
 */
export const copy = {
  /** An asset's figure while the eye hides it, and its worth while unpriced. */
  hidden: "$••••••",
  unpriced: "Not priced yet",
  price: "{symbol} price",
  priceFailed: "Couldn't load the price. Trying again shortly.",
  move: {
    up: "↑ {usd} ({percent}%) today",
    down: "↓ {usd} ({percent}%) today",
    flat: "No change today",
  },
  /** An asset row's move today under its worth, as the web's row shows it. Proposed copy, pending review. */
  rowMove: { up: "↑ {percent}%", down: "↓ {percent}%" },
  chart: "{symbol} price, {timeframe}",
  chartFailed: "Couldn't load the chart. Trying again shortly.",
  about: "About {symbol}",
  market: {
    title: "Asset info",
    marketCap: "Market cap",
    volume: "24h volume",
    fullyDiluted: "Fully diluted value",
    supply: "Total supply",
  },
}
