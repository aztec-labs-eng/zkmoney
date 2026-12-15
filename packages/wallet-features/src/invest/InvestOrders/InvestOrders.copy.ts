// Proposed copy, pending review.
export default {
  list: "Orders",
  open: { buy: "Buying {symbol}", sell: "Selling {symbol}" },
  done: { buy: "Bought {symbol}", sell: "Sold {symbol}" },
  undone: { buy: "{symbol} not bought", sell: "{symbol} not sold" },
  usual: "Usually about 15 min",
  finished: "Done",
  waiting: "Waiting for price.",
  waitingBody: "The {symbol} price moved more than {percent}%. Your order runs if it comes back.",
  recover: "Send to Ethereum address",
  recovered: "{amount} sent to {address} on Ethereum",
  failed: "Your money hasn't moved.",
  stranded: "This order was left unfinished by an old version.",
  credit: "+{amount}",
} as const
