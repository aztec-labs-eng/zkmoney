/** The activity's words, as the web wallet's rows and detail sheet say them. */
export const copy = {
  status: {
    pending: "Pending",
    failed: "Failed",
    completed: "Completed",
    sending: "Sending",
    receiving: "Receiving",
  },
  filters: {
    All: "All",
    Sent: "Sent",
    Received: "Received",
    Pending: "Pending",
    /** Proposed: paylinks this account made that are still open, which it can take back. */
    Paylinks: "Open paylinks",
  },
  type: { send: "Send", receive: "Receive" },
  title: { sent: "Sent", received: "Received" },
  linkTitle: { sent: "Send via paylink", unsettled: "Paylink" },
  subtitle: "{tag}.zk.money",
  /** A deposit that registered the account's @tag, as the web's row badges it. */
  registration: "Registration",
  /** The tag a tag purchase bought, as the web's row badges it. */
  tag: "@{tag}",
  expiry: {
    none: "--",
    expired: "Expired",
    day: "{days} day remaining",
    days: "{days} days remaining",
  },
}
