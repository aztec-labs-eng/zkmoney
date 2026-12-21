/** The search's words, the words it answers to, and the pages it offers. */
export default {
  label: "Search people, activity and pages",
  placeholder: "Search",
  cancel: "Cancel",
  noResults: "No results",
  /**
   * The settings the search changes or opens in place, under Settings' title, by their titles and
   * the words people type for them.
   */
  settings: {
    hideBalance: { title: "Hide balance", keywords: ["show balance", "privacy"] },
    darkMode: { title: "Dark mode", keywords: ["theme", "night", "light mode", "appearance"] },
    notifications: { title: "Notifications", keywords: ["alerts", "bell"] },
    logOut: { title: "Log out", keywords: ["sign out", "logout", "signout"] },
  },
  sections: { people: "People", activity: "Activity", actions: "Pages" },
  /** `{amount}` is a figure, as "$10.00"; `{tag}` is a tag without its @. */
  send: "Send {amount} to @{tag}",
  /** A pasted pay link or tag, or a typed send without an amount. */
  sendTo: "Send to @{tag}",
  /** A typed request, which makes a link anyone can pay. */
  request: "Request {amount}",
  /** A request to a person: it goes to them, who can pay it from their requests. */
  requestFrom: "Request {amount} from @{tag}",
  /** A request to a person without an amount, which its sheet asks for. */
  requestFromAny: "Request from @{tag}",
  /** A typed paylink, which opens its sheet with the amount filled in. */
  paylink: "Send a {amount} paylink",
  /** A token Add money lists, typed after "deposit". `{symbol}` is its symbol, as "USDC". */
  deposit: "Deposit {symbol}",
  /**
   * A typed move between the wallet and Savings, by where it goes. Its sheet opens with the amount
   * filled in.
   */
  move: { savings: "Add {amount} to Savings", wallet: "Move {amount} to Wallet" },
  /** Copies the account's own tag in place, as the tag chip on Receive does. */
  copyTag: { title: "Copy your tag", keywords: ["my tag", "tag", "username"] },
  actions: {
    send: { title: "Send", keywords: ["pay", "transfer"] },
    receive: { title: "Receive", keywords: ["request"] },
    scan: { title: "Scan", keywords: ["qr code", "camera", "paste link"] },
    contacts: { title: "Contacts", keywords: ["people", "friends", "add contact"] },
    activity: { title: "Activity", keywords: ["history", "transactions", "payments"] },
    settings: { title: "Settings", keywords: ["theme", "dark mode", "appearance", "hide balance"] },
    addMoney: {
      title: "Add money",
      keywords: ["deposit", "top up", "add funds", "my address", "deposit address"],
    },
    /** The page that sends to a wallet address, which withdraws to Ethereum. */
    withdraw: { title: "Withdraw", keywords: ["withdrawal", "cash out", "exchange"] },
    /** Activity's open paylinks, where one can be taken back. */
    paylinks: { title: "Paylinks", keywords: ["paylink", "take back", "cancel paylink"] },
    /** Receive's QR code, link and tag. */
    yourCode: { title: "Your QR code", keywords: ["my qr", "qr code", "my tag", "pay code"] },
    accounts: { title: "Accounts", keywords: ["total value", "balances", "overview"] },
    savings: { title: "Savings", keywords: ["vaults", "earn", "yield", "interest"] },
    addToSavings: { title: "Add to Savings", keywords: ["save", "move to savings"] },
    moveToWallet: { title: "Move to Wallet", keywords: ["move out", "take out"] },
  },
  /** The verbs that start a typed send or request, and the words before its tag or amount. */
  intents: {
    send: { verbs: ["send", "pay"], joins: { to: "tag" } },
    request: { verbs: ["request", "ask"], joins: { from: "tag", for: "amount" } },
    paylink: { verbs: ["paylink"], joins: { for: "amount" } },
  },
  /** The verb that names a token Add money lists, as "deposit usdc". */
  depositVerb: "deposit",
  /**
   * A typed move, as "add 50 to savings": each verb names where it goes, unless a place follows
   * the join.
   */
  moveWords: {
    verbs: { add: "savings", move: "wallet" },
    join: "to",
    places: ["savings", "wallet"],
  },
  today: "today",
  yesterday: "yesterday",
  thisWeek: "this week",
  lastWeek: "last week",
  thisMonth: "this month",
  lastMonth: "last month",
  /** The words before a date that name nothing: "in November", "on Dec 3". */
  dateJoins: ["in", "on"],
  /** The word between a day and its month: "3rd of December". */
  of: "of",
  /** The words that keep only the activity in a state: "failed last week". */
  statuses: { sent: "sent", received: "received", pending: "pending", failed: "failed" },
  /** The words before a figure that keep only larger amounts, or smaller: "over $100". */
  above: ["over", "above", "more than"],
  below: ["under", "below", "less than"],
  /** What may follow a day of the month: "25th". */
  ordinals: ["st", "nd", "rd", "th"],
  months: [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
  ],
} as const
