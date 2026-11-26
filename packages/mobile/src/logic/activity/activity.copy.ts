/** The activity's words, as the web wallet's rows and detail sheet say them. */
export const copy = {
  counterparty: {
    deposit: "Deposit",
    requestLink: "Requested via paylink",
    faucet: "Faucet",
    unknown: "Unknown",
    unknownSender: "Unknown sender",
    tag: "@{tag}",
  },
  status: {
    pending: "Pending",
    failed: "Failed",
    completed: "Completed",
    sending: "Sending",
    receiving: "Receiving",
    unpaid: "Unpaid",
    paid: "Paid",
  },
  amount: { detecting: "Detecting amount…", unknown: "—" },
  filters: { All: "All", Sent: "Sent", Received: "Received", Pending: "Pending" },
  type: { send: "Send", receive: "Receive" },
  title: { sent: "Sent", received: "Received" },
  linkTitle: { sent: "Send via paylink", unsettled: "Paylink" },
  subtitle: "{tag}.zk.money",
  expiry: {
    none: "--",
    expired: "Expired",
    day: "{days} day remaining",
    days: "{days} days remaining",
  },
}
