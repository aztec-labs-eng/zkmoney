export default {
  title: "Payments",
  apps: { title: "Send to an app, card or wallet", body: "ether.fi, Hyperliquid and more." },
  // Proposed copy, pending review.
  link: {
    title: "Pay anyone via link",
    body: "Skip asking for an address.",
    action: "Create link",
  },
  // Proposed copy, pending review.
  otherTypes: "Other payment types",
  deposit: { title: "Deposit", subtitle: "From Ethereum or another chain" },
  send: { title: "Send", subtitle: "To a @tag or a wallet address" },
  // Proposed copy, pending review.
  request: { title: "Request", subtitle: "Share a link or QR code that anyone can pay" },
  withdraw: { title: "Withdraw", subtitle: "To a fresh address, wallet or card" },
} as const
