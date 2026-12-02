/** The request landing page's own words, where they differ from the catalog's. */
export default {
  /** Why a link can't be paid, keyed by the page's problem. */
  problems: {
    unknownPayee: "There's no zk.money account with this name.",
    requesterMismatch: "@{tag} no longer matches this payment request",
    expired: "This payment request has expired.",
    wrongNetwork: "This payment request is for a different network.",
    wrongToken: "This payment request is for a token this wallet doesn't support.",
    legacyUnverifiable:
      "This link is from an older app version and can't be paid from the web without an account — sign up, or open it in the zk.money app.",
    // Proposed copy, pending review.
    requesterMoved: "@{tag} moved to a new account. Ask them for a new request link.",
    requesterChanged: "@{tag} now belongs to a different account. Don't pay this link.",
  },
  payWithWallet: "Pay with a wallet",
  publicPayment: "Public onchain payment.",
  feePublicPayment: "A fee applies. Public onchain payment.",
  feeApplies: "A fee applies.",
  chooseHowToPay: "Choose how to pay",
  /** Over the pay buttons when the link's @tag could not be checked against its address. */
  tagWarning: "{warning} — check with them before sending.",
  tagWarnings: {
    unregistered: "@{tag} is no longer registered",
    // Proposed copy, pending review.
    unchecked: "We couldn't look up @{tag}",
  },
  title: "Payment request",
  unreadable: "This payment-request link could not be read.",
  openFailed: "Couldn't open this request. Check your connection and reload.",
  payTag: "Pay @{tag}",
  anyAmount: "Any amount",
  shareTitle: "Pay @{tag}",
  payWithZkMoney: "Pay with zk.money",
  logIn: "Log in",
  createAccount: "Create account",
  backToOptions: "Back to payment options",
  prepareFailed: "Couldn't prepare a payment address.",
  preparing: "Preparing a payment address…",
  linkExpired: "This link has expired.",
  back: "Back",
  free: "Free",
  noFee: "No fee. Your payment stays private.",
  tryAgain: "Try again",
  ownPreview: "This is a preview of your pay page. Share it to get paid.",
  copied: "Copied",
  shareLink: "Share link",
  payWithZkMoneyInstead: "Pay with zk.money instead",
  alreadyHaveAccount: "Already have zk.money?",
  /** The paid page's pill once the payer said they paid another way. Proposed copy, pending review. */
  youPaidTag: "You paid @{tag} {amount}",
  payPrivately: "Pay privately next time",
  /** The paid page's card: a private payment as the people outside it see it. */
  from: "From",
  to: "To",
  privatePayment: "Private payment · Today",
  onlyYouSee: "Only you and the recipient can see this",
} as const
