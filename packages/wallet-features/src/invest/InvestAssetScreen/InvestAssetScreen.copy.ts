export default {
  currency: "USD",
  toggleBalance: "Toggle balance visibility",
  unpriced: "Not priced yet",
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
  market: {
    marketCap: "Market cap",
    volume: "24h volume",
    fullyDiluted: "Fully diluted value",
    supply: "Total supply",
  },
  // Proposed copy, pending review.
  about: "About {name}",
  back: "Back",
  arriving: "On its way, arrives around {time}",
  arrivingSoon: "On its way",
  withdrawLater: "You can withdraw once it arrives.",
  marketTitle: "Market",
  unit: "1 {symbol}",
  priceLabel: "Price",
  priceMove: {
    up: "↑ {percent}% {range}",
    down: "↓ {percent}% {range}",
    flat: "No change {range}",
  },
  range: {
    "1H": "in the past hour",
    "1D": "today",
    "1W": "in the past week",
    "1M": "in the past month",
    "1Y": "in the past year",
  },
} as const
