export default {
  // Proposed: a row's title says what happened.
  title: {
    sentTo: "Sent to {name}",
    receivedFrom: "Received from {name}",
    sentViaPaylink: "Sent via paylink",
    receivedViaPaylink: "Received via paylink",
    withdrawalTo: "Withdrawal to {name}",
    depositFrom: "Deposit from {name}",
    toVault: "To {vault} vault",
    fromVault: "From {vault} vault",
    toSavings: "To Savings",
    fromSavings: "From Savings",
  },
  // Proposed: what an entry in flight or failed says in place of, or before, its time.
  status: {
    sending: "Sending…",
    receiving: "Receiving…",
    inProgress: "In progress",
    failed: "Failed",
  },
  withTime: "{status} · {time}",
  ethereum: "Ethereum",
} as const
