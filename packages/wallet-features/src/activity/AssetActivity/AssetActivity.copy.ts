export default {
  // Proposed copy, pending review.
  title: "Activity",
  viewAll: "View all",
  // Proposed copy, pending review: an investing asset's activity rows.
  kind: { deposit: "Deposit", withdraw: "Withdraw", buy: "Buy", sell: "Sell" },
  arriving: "Arriving around {time}",
  arrivingSoon: "Arriving soon",
  inProgress: "In progress",
  /** An order the relayer gave up on: its detail sends the money to an Ethereum address. */
  unrun: "Hasn't run yet",
  estimate: "≈ {amount}",
  // Proposed copy, pending review: a deposit whose money went back to Ethereum.
  recovered: "Recovered to Ethereum · {date}",
} as const
