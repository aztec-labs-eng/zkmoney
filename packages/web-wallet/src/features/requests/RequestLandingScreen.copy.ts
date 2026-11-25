/** The request landing page's own words, where they differ from the catalog's. */
export default {
  /** Why a link can't be paid, keyed by the page's problem. */
  problems: {
    unknownPayee: "There's no zk.money account with this name.",
    requesterMismatch: "@{tag} no longer matches this request link",
    expired: "This request link has expired.",
    wrongNetwork: "This request link is for a different network.",
    wrongToken: "This request link is for a token this wallet doesn't support.",
    legacyUnverifiable:
      "This link is from an older version of zk.money. To pay it, sign up or open it in the zk.money app.",
    // Proposed copy, pending review.
    requesterMoved: "@{tag} moved to a new account. Ask them for a new request link.",
    requesterChanged: "@{tag} now belongs to a different account. Don't pay this link.",
  },
  payWithWallet: "Pay with a wallet",
  publicPayment: "This payment will be public on the blockchain.",
  feePublicPayment: "A fee applies. This payment will be public on the blockchain.",
  feeApplies: "A fee applies.",
  chooseHowToPay: "Choose how to pay",
  /** Over the pay buttons when the link's @tag could not be checked against its address. */
  tagWarning: "{warning}. Check with them before you pay.",
  tagWarnings: {
    unregistered: "@{tag} is no longer registered",
    // Proposed copy, pending review.
    unchecked: "We couldn't look up @{tag}",
  },
} as const
