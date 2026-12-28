// Proposed copy for a connected dapp's transactions: not yet vetted.
export default {
  /** The operation's line, e.g. "swap for app.example". */
  summary: "{calls} for {site}",
  /** Beside the site in Activity. */
  app: "App",
  /** A call whose function the wallet could not name. */
  unnamed: "Unnamed function",
  /** Several calls: the first, then how many more. */
  more: "{first} and {count} more",
} as const
