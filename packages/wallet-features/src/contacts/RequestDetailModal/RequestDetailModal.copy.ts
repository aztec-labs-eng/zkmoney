export default {
  status: {
    pending: "Unpaid",
    fulfilled: "Completed",
    declined: "Declined",
    cancelled: "Cancelled",
  },
  cancel: {
    action: "Cancel request",
    done: "Request cancelled",
  },
  title: "Request",
  handle: "{handle}.zk.money",
  openChat: "Open chat with {handle}",
  viaPaylink: "Via paylink",
  rows: {
    amount: "Amount",
    note: "Note",
    date: "Request date",
    hash: "Payment ID",
    status: "Status",
  },
} as const
