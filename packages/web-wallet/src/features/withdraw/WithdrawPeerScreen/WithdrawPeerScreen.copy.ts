export default {
  title: "Cash out with Peer",
  close: "Close",
  subtitle:
    "Sell USDC on Peer to people who pay you by Venmo, Revolut, Wise and more. The money goes to your own account.",
  steps: [
    "Open Peer and sign in. Peer creates a wallet for you if you don't have one.",
    "Start a sell order and add USDC from Ethereum. Copy the address Peer gives you.",
    "Paste it below and withdraw USDC to it. Then finish the sell order on Peer.",
  ],
  openPeer: "Open Peer",
  openPeerHint: "Opens Peer in a new tab",
  field: "Peer address for USDC on Ethereum",
  placeholder: "Paste the address from Peer",
  clear: "Clear address",
  paste: "Paste",
  notAnAddress: "That isn't an Ethereum address.",
  network: {
    title: "Use an address Peer gave you for Ethereum",
    body: "Peer moves your USDC to Base for the sale. An address for another network may not receive funds sent on Ethereum.",
  },
  screening: {
    checking: "Checking address…",
    blocked: "This address can't receive withdrawals.",
    error: "Couldn't verify this address. Check your internet connection or try another address.",
  },
  continue: "Continue",
  walletName: "Peer",
  assetNote: "Peer takes USDC on Ethereum.",
} as const
