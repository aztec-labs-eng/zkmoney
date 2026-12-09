export default {
  payAgain: "Pay again",
  payWithWallet: "Pay with a wallet",
  fee: "Fee",
  payTo: "Pay to",
  feeExceeds: "The fee exceeds what was requested.",
  payFixed: "Pay {amount} to @{tag}",
  payOpen: "Pay @{tag}",
  l1Note: "Send {symbol} to @{tag}'s address from any exchange, or from a wallet you connect.",
  payFrom: "Pay from",
  paymentAddress: "Payment address",
  wallet: "Wallet",
  overLimit: {
    public: "Over the {limit} limit. Ask the requester for a new request with a smaller amount.",
    protocol:
      "Over the network's maximum per deposit. Ask the requester for a new request with a smaller amount.",
    // The capacity line says why; this says what it holds.
    capacity: "Copy and scan are paused until this payment fits current capacity.",
    ceiling: "Ask the requester for a new request with a smaller amount.",
  },
  capacityDetail: "To fit current capacity, send at most {amount}.",
  summaryLabel: "Pay @{tag}",
  anyAmount: "Any amount",
  feeIncluded: "Includes a {fee} deposit fee",
  expired: "This link has expired. Ask @{tag} for a new one.",
  sent: "Payment sent. @{tag} receives it once Ethereum confirms it.",
  unresolved:
    "A payment to this address may already be on its way. Check your wallet's activity before you pay again.",
  back: "Back",
  close: "Close",
  show: "Show",
  copied: "Copied",
  copy: "Copy",
  minimum:
    "Send more than {fee}. That much is kept as the deposit fee. Anything at or below it is lost.",
  importantInfo: "Important information",
} as const
