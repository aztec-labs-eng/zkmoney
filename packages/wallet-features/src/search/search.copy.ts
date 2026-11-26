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
  /** A pasted pay link or tag. */
  sendTo: "Send to @{tag}",
  actions: {
    send: { title: "Send", keywords: ["pay", "transfer"] },
    receive: { title: "Receive", keywords: ["request", "deposit", "top up", "add funds"] },
    scan: { title: "Scan", keywords: ["qr code", "camera", "paste link"] },
    contacts: { title: "Contacts", keywords: ["people", "friends", "add contact"] },
    activity: { title: "Activity", keywords: ["history", "transactions", "payments"] },
    settings: { title: "Settings", keywords: ["theme", "dark mode", "appearance", "hide balance"] },
  },
  /** The verbs that start a send typed into the search, as "send 10 to @ada". */
  sendVerbs: ["send", "pay"],
  sendToWord: "to",
  today: "today",
  yesterday: "yesterday",
  thisWeek: "this week",
  lastWeek: "last week",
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
