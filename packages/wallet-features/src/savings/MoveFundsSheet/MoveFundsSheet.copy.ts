export default {
  fallbackEstimate: "Usually about 40 min",
  // Proposed copy, pending review.
  main: "Wallet",
  // Proposed copy, pending review.
  mainInitial: "W",
  savings: "Savings",
  feeNotCovered: "Enter more than the {fee} network fee.",
  quoteChanged: "Fees went up since your review: {fee} now. Nothing was sent.",
  label: "Move money",
  close: "Close",
  back: "Back",
  title: {
    in: "Add to Savings",
    // Proposed copy, pending review.
    out: "Move to Wallet",
    route: "Move money",
  },
  /** The passkey sheet's title, by the move's way. */
  working: {
    in: "Adding to Savings…",
    out: "Moving to Wallet…",
    route: "Moving money…",
  },
  from: "From",
  to: "To",
  amountFrom: "Amount to move from {account}",
  assetUsd: "{symbol} · ≈ {usd}",
  available: "Available:",
  max: "Max",
  overspent: "You don't have enough money for this. Enter a lower amount.",
  overVault: "That's more than this vault holds. Use Change to move from another vault.",
  noTerms: "Money can't move into this vault because its terms aren't available.",
  feeOverspent:
    "You don't have enough for this amount plus the fee ({amount}). Enter a lower amount.",
  l1Fee: "Network fee",
  pays: "{account} pays",
  receives: "{account} receives",
  vaultName: "{symbol} vault",
  switchNote: {
    higher: "{from} → {to} APY. On {amount} that is about {gain} more a year.",
    lower: "{from} → {to} APY. This vault earns less.",
  },
  earnedRestarts:
    "Your earnings so far stay in your balance. Earned starts again in the new vault.",
  gettingFee: "Getting fee…",
  rate: "{apy} APY",
  separator: " · ",
  review: "Review",
  amount: "Amount",
  estimatedTime: "Estimated time",
  confirm: "Confirm move",
} as const
