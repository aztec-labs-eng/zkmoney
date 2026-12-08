/** The activity's words, as the web wallet's rows and detail sheet say them. */
export const copy = {
  status: {
    pending: "Pending",
    failed: "Failed",
    completed: "Completed",
    sending: "Sending",
    receiving: "Receiving",
  },
  filters: { All: "All", Sent: "Sent", Received: "Received", Pending: "Pending" },
  type: { send: "Send", receive: "Receive" },
  title: { sent: "Sent", received: "Received" },
  linkTitle: { sent: "Send via paylink", unsettled: "Paylink" },
  subtitle: "{tag}.zk.money",
  /** A deposit that registered the account's @tag, as the web's row badges it. */
  registration: "Registration",
  /** A Savings move that landed, as Paper's Savings frames word its row. */
  moved: "Moved",
  /** Where a Savings move went, under its sheet's title, as Paper's S4 words it. */
  route: { in: "Wallet to {vault}", out: "{vault} to Wallet" },
  /** The tag a tag purchase bought, as the web's row badges it. */
  tag: "@{tag}",
  expiry: {
    none: "--",
    expired: "Expired",
    day: "{days} day remaining",
    days: "{days} days remaining",
  },
}
