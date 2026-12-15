/** What a payer reads on a split's link. */
export default {
  title: "Split a bill",
  unreadable: "This link could not be read.",
  notReady: "This split isn't ready yet. It opens here on its own once it's set up.",
  loadFailed: "Couldn't open this split. Check your connection and try again.",
  /** The bill and how many people split it, the requester included. */
  caption: "{total} split {count} ways. Pick your name.",
  /** The requester on the list, by their zk.money name. */
  requesterTag: "{tag}.zk.money",
  /** Where a listed share's amount sits, once its payer paid. */
  paidRow: "Paid",
  notOnList: "I’m not on the list",
  /** Over the open places' amounts, when they differ, for a payer not on the list. */
  pickAmount: "Pick the amount you're paying.",
  askToAdd: "Not on the list? Ask {tag} to add you.",
  continue: "Continue",
  pay: "Pay",
  settled: "Everyone has paid their share",
  /** The fully paid page's heading; the marketing site's closing heading, word for word. */
  yourMoneyIs: "Your money is",
  yourBusiness: "your business",
  /** The fully paid page's switch; "You see" is the marketing site's hero card's. */
  youSee: "You see",
  blockchainSees: "The blockchain sees",
  cancelled: "{tag} cancelled this request.",
  payNamed: "{name}, pay {tag}",
  payTag: "Pay {tag}",
  /** Over the share, once the payer picks zk.money and has yet to sign in. */
  payOnZkMoney: "Pay {tag} on zk.money",
  yourShareOf: "Your share of {note}",
  yourShare: "Your share",
  howToPay: "How do you want to pay?",
  cryptoWallet: "Crypto wallet",
  recommended: "Recommended",
  cryptoBody: "From any wallet on {network}",
  preparing: "Preparing a payment address…",
  zkMoney: "zk.money",
  zkMoneyBody: "Free, private and instant",
  tryAgain: "Try again",
  youPaid: "You paid your {amount} share",
  createAccount: "Create account",
  haveAccount: "Already have an account?",
  signIn: "Sign in",
  back: "Back",
} as const
