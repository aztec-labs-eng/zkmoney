export default {
  // Proposed copy, pending review.
  title: "Double or nothing",
  subtitle: "Request funds, and let them flip for it",
  amount: "Amount",
  note: "What's it for? (optional)",
  explainer:
    "They pay {amount}, or flip for it: heads they pay you {double}, tails they pay nothing.",
  amountTooSmall: "Enter an amount above $0",
  next: "Continue",
  confirmTitle: "Open this request?",
  rows: {
    amount: "Request",
    heads: "Heads",
    tails: "Tails",
  },
  headsValue: "You get {double}",
  tailsValue: "You get nothing",
  openFor: "Open request for {amount}",
  openedTitle: "Your request is open",
  openedNote: "Send the link. They can pay {amount}, or flip for {double} or nothing.",
  share: "Share the link",
  copy: "Copy link",
  copied: "Copied",
  shareTitle: "Double or nothing",
  shareText: "Pay me {amount}, or flip for it: {double} or nothing.",
} as const
