export default {
  title: "Fiat withdrawal",
  close: "Close",
  subtitle: "Choose how to sell your funds for fiat.",
  peer: {
    title: "Peer",
    body: "Sell USDC to a person who pays you by Revolut, Wise, Cash App and more. Peer holds your USDC in escrow until the buyer's payment is proved. The buyer sees your payment handle.",
  },
  transak: {
    title: "Transak",
    body: "Sell to a licensed provider. Verify your ID with Transak once, then get paid to your bank account or card.",
  },
  status: {
    mainnetOnly: "Only supported on mainnet",
    testnetOnly: "Only supported on testnet",
    unavailable: "Not available on this deployment",
  },
} as const
