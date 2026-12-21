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
    requesterChanged: "@{tag} now belongs to a different account. Don't send money with this link.",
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
  title: "Request link",
  // Proposed copy, pending review.
  unreadable: "Can't read this request link",
  // Proposed copy, pending review: under `unreadable`, the way on.
  unreadableBody: "Check that you have the whole link, then open it again.",
  openFailed: "Couldn't open this request. Check your connection and reload.",
  // Proposed copy, pending review.
  payTag: "Send to @{tag}",
  anyAmount: "Any amount",
  // Proposed copy, pending review.
  shareTitle: "Send to @{tag}",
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
  ownPreview: "This is a preview of your request link. Share it so people can pay you.",
  copied: "Copied",
  shareLink: "Share link",
  payWithZkMoneyInstead: "Pay with zk.money instead",
  alreadyHaveAccount: "Already have zk.money?",
  /** The paid page's pill once the payer said they paid another way. Proposed copy, pending review. */
  youPaidTag: "You paid @{tag} {amount}",
  payPrivately: "Pay privately next time",
  /** The paid page's note while the requester hasn't confirmed the payment. Proposed copy. */
  waitingConfirm: "Waiting for @{tag} to confirm",
  /** In the waiting note: says the paid claim again, an hour after the last time. Proposed copy. */
  remind: "Remind",
  /** The paid page's card: a private payment as the people outside it see it. */
  from: "From",
  to: "To",
  privatePayment: "Private payment · Today",
  onlyYouSee: "Only you and the recipient can see this",
} as const
