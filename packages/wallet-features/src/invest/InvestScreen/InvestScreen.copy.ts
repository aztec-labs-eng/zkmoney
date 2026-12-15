export default {
  title: "Invest",
  currency: "USD",
  toggleBalance: "Toggle balance visibility",
  comingSoon: "Invest is coming soon",
  // Proposed copy, pending review.
  body: "Buy ether, bitcoin and gold, straight from your wallet.",
  unpriced: "Not priced yet",
  failed: "Couldn't load your investments. Your balance hasn't changed.",
  retry: "Try again",
  // Buy and Sell are proposed copy, pending review.
  actions: { buy: "Buy", sell: "Sell", deposit: "Deposit", withdraw: "Withdraw" },
  price: "{symbol} price",
  priceFailed: "Couldn't load the price. Trying again shortly.",
  move: {
    up: "↑ {usd} ({percent}%) today",
    down: "↓ {usd} ({percent}%) today",
    flat: "No change today",
  },
  chart: "{symbol} price, {timeframe}",
  chartFailed: "Couldn't load the chart. Trying again shortly.",
  timeframes: "Chart range",
  about: "About {symbol}",
  market: {
    title: "Asset info",
    marketCap: "Market cap",
    volume: "24h volume",
    fullyDiluted: "Fully diluted value",
    supply: "Total supply",
  },
  soon: {
    title: "Buy and sell are coming soon",
    body: "Until then, deposit {symbol} from an Ethereum wallet and withdraw it to one.",
  },
  // Proposed copy, pending review: what stands there once the asset is bought and sold.
  more: {
    title: "More assets are coming soon",
    body: "Bitcoin and gold are next.",
  },
} as const
