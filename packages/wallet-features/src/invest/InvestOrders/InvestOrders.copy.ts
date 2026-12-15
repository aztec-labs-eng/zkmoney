// Proposed copy, pending review.
export default {
  list: "Orders",
  open: { buy: "Buying {symbol}", sell: "Selling {symbol}" },
  done: { buy: "Bought {symbol}", sell: "Sold {symbol}" },
  undone: { buy: "{symbol} not bought", sell: "{symbol} not sold" },
  usual: "Usually about 15 min",
  finished: "Done",
  /** An order whose release the relayer gave up on: the wallet knows no more than that. */
  unrun: "This order hasn't run yet. You can send the money to an Ethereum address.",
  recover: "Send to Ethereum",
  recovered: "{amount} sent to {address} on Ethereum",
  failed: "Your money hasn't moved.",
  stranded: "This order was left unfinished by an old version.",
  credit: "+{amount}",
  estimate: "≈ {amount}",
  /** The bell's entry while an order's burn is sent. */
  bell: { in: "Buy order", out: "Sell order" },
  bellFailed: "Order failed",
} as const
