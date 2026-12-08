// Proposed copy, pending review.
/** The search's words, the words it answers to, and the pages it offers. */
export default {
  label: "Search people, activity and pages",
  placeholder: "Search",
  cancel: "Cancel",
  noResults: "No results",
  sections: { people: "People", activity: "Activity", actions: "Pages" },
  /** `{amount}` is a figure, as "$10.00"; `{tag}` is a tag without its @. */
  send: "Send {amount} to @{tag}",
  /** A pasted pay link or tag, or a typed send without an amount. */
  sendTo: "Send to @{tag}",
  /** A typed request, which makes a link anyone can pay. */
  request: "Request {amount}",
  /** A typed request that names a contact; the link still lets anyone pay. */
  requestFrom: "Request {amount} from @{tag}",
  actions: {
    send: { title: "Send", keywords: ["pay", "transfer"] },
    receive: { title: "Receive", keywords: ["request", "deposit", "top up", "add funds"] },
    scan: { title: "Scan", keywords: ["qr code", "camera", "paste link"] },
    contacts: { title: "Contacts", keywords: ["people", "friends", "add contact"] },
    activity: { title: "Activity", keywords: ["history", "transactions", "payments"] },
    settings: { title: "Settings", keywords: ["theme", "dark mode", "appearance", "hide balance"] },
  },
  /** The verbs that start a typed send or request, and the words before its tag or amount. */
  intents: {
    send: { verbs: ["send", "pay"], joins: { to: "tag" } },
    request: { verbs: ["request", "ask"], joins: { from: "tag", for: "amount" } },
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
