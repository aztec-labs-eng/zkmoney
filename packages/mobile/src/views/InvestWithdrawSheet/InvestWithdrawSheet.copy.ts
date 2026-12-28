/**
 * The Invest withdraw sheet's own words. The rest are the web's Invest withdrawal copy
 * (wallet-features' `withdraw/investWithdraw.copy`). `{symbol}` is the asset's symbol.
 */
// Proposed copy, pending review.
export const copy = {
  /** An amount of the asset while the eye hides it: no currency sign, since it isn't dollars. */
  hidden: "••••••",
  /** The review's title. `{amount}` is the asset's units, as `0.02 ETH`. */
  reviewTitle: "Withdraw {amount}?",
  onItsWay: "{symbol} is on its way",
  arrival: "ETH arrives in one Ethereum transaction, once the network confirms your withdrawal.",
  /** The burn reached the network before the withdrawal failed, so its funds may have moved. */
  reached: {
    title: "Your withdrawal may have gone through",
    body: "Check Activity before you try again.",
  },
  /** The burn never reached the network. */
  failed: "The withdrawal didn't go through. Your {symbol} is still in Investments.",
  /** After words that don't say whether money moved, for a burn that never reached the network. */
  nothingSent: "Nothing was sent.",
  done: "Done",
}
