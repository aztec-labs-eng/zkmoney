export default {
  status: {
    pending: "Unpaid",
    fulfilled: "Completed",
    declined: "Declined",
    cancelled: "Cancelled",
    // Proposed copy, pending review.
    toConfirm: "To confirm",
  },
  // Proposed copy, pending review.
  claimed: "@{tag} says they paid another way",
  confirmPaid: "Confirm",
  cancel: {
    title: "Cancel request?",
    cancelling: "Cancelling…",
    action: "Cancel request",
    done: "Request cancelled",
  },
  title: "Request",
  handle: "{handle}.zk.money",
  viaPaylink: "Via paylink",
  rows: {
    type: "Type",
    receive: "Receive",
    amount: "Amount",
    note: "Note",
    date: "Request date",
    hash: "Tx hash",
    status: "Status",
  },
} as const
