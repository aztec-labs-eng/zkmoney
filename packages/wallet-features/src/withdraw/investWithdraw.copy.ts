// Proposed copy, pending review.
export default {
  label: "Withdraw {symbol}",
  title: "Withdraw {symbol}",
  close: "Close",
  back: "Back",
  /** The tray's line while the burn is built, then once its amount is read. */
  summary: "Withdrawal to Ethereum",
  summaryAmount: "{amount} to Ethereum",
  /** The tray's line for a withdrawal to another network. Proposed copy, pending review. */
  summaryTo: "Withdrawal to {network}",
  summaryAmountTo: "{amount} to {network}",
  address: {
    label: "To",
    field: "Wallet address on Ethereum",
    placeholder: "0x address",
    paste: "Paste",
    clear: "Clear",
    invalid: "Enter a wallet address on Ethereum.",
    /** Why Continue waits, once it is pressed while the address is checked. */
    checking: "We're still checking this address.",
    blocked: "This address can't receive withdrawals.",
    unchecked: "We couldn't check this address.",
    retry: "Try again",
  },
  amountLabel: "Amount",
  amountField: "Amount of {symbol} to withdraw",
  available: "Available:",
  max: "Max",
  noFigure: "--",
  overspent: "You don't have enough money for this. Enter a lower amount.",
  limit: "One withdrawal takes up to {limit}. Enter a lower amount.",
  feeNotCovered: "Enter more than the {fee} fee.",
  feeOverAmount: "Enter more than the fee.",
  unquoted: "We couldn't price this withdrawal. Check that the address can receive ETH.",
  /** The bridge to another network did not price it. Proposed copy, pending review. */
  unquotedBridge: "We couldn't price this withdrawal. Try again in a moment.",
  /** The bridge takes no less, or no more, than this. Proposed copy, pending review. */
  bridgeLeast: "This network takes at least {least}. Enter a higher amount.",
  bridgeMost: "This network takes up to {most}. Enter a lower amount.",
  fee: "Fee",
  /** The rows the review's fee info lists. Proposed copy, pending review. */
  feeBreakdown: {
    network: "Network fee",
    /** Proposed copy, pending review. */
    bridge: "Bridge fee",
    protocol: "Protocol fee",
  },
  /** An amount of the asset beside what it is worth in dollars. */
  priced: "{amount} ({usd})",
  receives: "You receive",
  review: "Review",
  from: "From",
  // Proposed copy, pending review: the account renamed from Invest.
  invest: "Investments",
  to: "To",
  amount: "Amount",
  requoted: "Fees went up since your review. Nothing was sent.",
  confirm: "Withdraw {symbol}",
  working: "Withdrawing {symbol}…",
} as const
