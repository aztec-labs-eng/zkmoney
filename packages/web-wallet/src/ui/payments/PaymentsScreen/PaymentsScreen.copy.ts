export default {
  title: "Payments",
  apps: { title: "Send to an app, card or wallet", body: "ether.fi, Hyperliquid and more." },
  link: {
    title: "Send by paylink",
    body: "Skip asking for an address.",
    action: "Create paylink",
  },
  otherTypes: "Other payment types",
  deposit: { title: "Deposit", subtitle: "From Ethereum or another chain" },
  send: { title: "Send", subtitle: "To a @tag or a wallet address" },
  request: { title: "Receive", subtitle: "Share your QR code or a request link" },
  withdraw: { title: "Withdraw", subtitle: "To a fresh address, wallet or card" },
} as const
