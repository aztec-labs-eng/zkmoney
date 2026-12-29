export default {
  decline: "Decline",
  label: "Request",
  /** The sheet's title, as the Requests page words a request to you. */
  title: "Asked you",
  date: "Date",
  openChat: "Open chat with {name}",
  status: "Status",
  unpaid: "Unpaid",
  to: "To",
  note: "Note",
  fee: "Fee",
  free: "Free",
  amount: "Amount",
  send: "Send",
  // Proposed: a request from outside the contacts (Figma 2637:49539). The Content System bars
  // "payment request", so the title is the sheet's label.
  nonContact: {
    title: "Request",
    notContact: "@{handle} is not in your contacts",
    warning: "Only pay if you know who this is. Payments on zk.money cannot be reverted.",
    requestedBy: "Requested by",
    pay: "Pay",
    savesContact: "Paying adds @{handle} to your contacts.",
  },
} as const
