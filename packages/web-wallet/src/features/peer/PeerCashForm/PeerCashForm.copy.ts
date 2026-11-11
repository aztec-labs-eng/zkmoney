// Proposed copy for Peer Cash, pending review.
export default {
  app: "Payment app",
  loadingApps: "Loading payment apps…",
  appsFailed: "Couldn't load Peer's payment apps. Try again later.",
  currency: "Currency",
  payee: "Your handle on {app}",
  amount: "USDC to sell",
  amountPlaceholder: "0.00",
  notAnAmount: "Enter an amount in USDC, with up to 6 decimals.",
  estimate:
    "About {amount} {currency} at today's rate. Not a quote: a buyer's rate is set when they match.",
  handleSeen: {
    title: "Buyers see your handle",
    body: "A buyer pays your {app} account, so they see your handle and the name on that account.",
  },
  keepOpen: {
    title: "Come back to finish listing",
    body: "Your withdrawal lands in about 15 to 40 minutes. zk.money then lists your USDC on Peer, while the wallet is open.",
  },
  continue: "Continue",
  checking: "Checking with Peer…",
} as const
