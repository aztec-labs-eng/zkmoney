export default {
  status: {
    pending: "Unpaid",
    fulfilled: "Completed",
    declined: "Declined",
    cancelled: "Cancelled",
    // Proposed: a sent request on its way to its payer, and one that did not go out.
    sending: "Sending…",
    failed: "Failed",
  },
  cancel: {
    action: "Cancel request",
  },
  // Proposed: sends a request that failed again.
  retry: "Retry",
  title: "Request",
  handle: "{handle}.zk.money",
  openChat: "Open chat with {handle}",
  viaPaylink: "Via paylink",
  rows: {
    amount: "Amount",
    note: "Note",
    date: "Request date",
    hash: "Transaction ID",
    status: "Status",
  },
} as const
