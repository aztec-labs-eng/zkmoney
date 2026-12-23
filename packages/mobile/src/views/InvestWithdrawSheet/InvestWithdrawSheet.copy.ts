/**
 * The Invest withdraw sheet's own words. The rest are the web's Invest withdrawal copy
 * (wallet-features' `withdraw/investWithdraw.copy`). `{symbol}` is the asset's symbol.
 */
// Proposed copy, pending review.
export const copy = {
  /** An amount of the asset while the eye hides it: no currency sign, since it isn't dollars. */
  hidden: "••••••",
  onItsWay: "{symbol} is on its way",
  arrival: "ETH arrives in one Ethereum transaction, once the network confirms your withdrawal.",
  /** The burn reached the network before the withdrawal failed, so its funds may have moved. */
  reached: {
    title: "Your withdrawal may have gone through",
    body: "Check Activity before you try again.",
  },
  done: "Done",
}
