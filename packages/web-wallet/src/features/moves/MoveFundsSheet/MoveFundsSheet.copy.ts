export default {
  payback: {
    day: "{count} day",
    days: "{count} days",
    month: "{count} month",
    months: "{count} months",
    year: "{count} year",
    years: "{count} years",
  },
  fallbackEstimate: "Usually about 40 min",
  main: "Main Account",
  feeNotCovered: "The amount does not cover the L1 fee ({fee}).",
  label: "Move funds",
  close: "Close",
  from: "From",
  swap: "Swap direction",
  to: "To",
  /** Proposed: a held position the profile does not name. */
  otherPosition: "Other position",
  amountToMove: "Amount to move",
  available: "Available:",
  max: "MAX",
  overspent: "Balance not enough",
  feeOverspent: "Balance not enough for the amount plus the fee ({amount})",
  l1Fee: "L1 fee",
  pays: "{account} pays",
  receives: "{account} receives",
  gettingFee: "Getting fee…",
  review: "Review",
  amount: "Amount",
  estimatedTime: "Estimated time",
  keepOpen: "Keep this tab open until the move is sent.",
  confirm: "Confirm move",
  /** Proposed: where a move out of the wrapped native token goes. */
  destination: "Send to",
  /** Proposed. */
  l1Destination: "An L1 address, as ETH",
  /** Proposed. */
  l1Address: "L1 address",
  /** Proposed. */
  l1AddressPlaceholder: "0x…",
  /** Proposed. */
  l1AddressInvalid: "Enter a valid L1 address",
} as const
