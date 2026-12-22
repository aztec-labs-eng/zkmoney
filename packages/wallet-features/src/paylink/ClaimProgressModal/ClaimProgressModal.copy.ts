export default {
  /** The receipt's title, by the phase the cash-out ended in. */
  title: {
    done: "Payment claimed",
    recovered: "Claim recovered",
    recoverable: "Claim needs recovery",
    failed: "Claim failed",
  },
  label: "Claim receipt",
  close: "Close",
  youReceived: "You received",
  recovered: "Recovered",
  amount: "Amount",
  note: "Note",
  recoveredTo: "Recovered to",
  to: "To",
  token: "Token",
  network: "Network",
  date: "Date",
  txHash: "Transaction ID",
  viewOnEtherscan: "View on Etherscan",
  /** A bridge-out's fill, on its destination chain's explorer. Proposed. */
  viewOnChain: "View on {chain} explorer",
  status: "Status",
} as const
