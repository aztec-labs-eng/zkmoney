export default {
  label: {
    youSent: "You sent",
    sentYou: "{name} sent you",
    requested: "{name} requested",
    youRequested: "You requested",
    withdrawal: "Withdrawal to {name}",
    deposit: "Deposit from {name}",
  },
  meta: {
    unpaid: "{time} · Unpaid",
    paid: "{time} · Paid",
    declined: "{time} · Declined",
    failed: "Failed · {time}",
    cancelled: "Cancelled · {time}",
    sending: "Sending…",
    arriving: "Pending",
    needsRecovery: "Needs recovery",
    recovered: "Recovered",
  },
  detecting: "Detecting amount…",
  aria: {
    request: "Request details",
    transaction: "Transaction details",
  },
} as const
