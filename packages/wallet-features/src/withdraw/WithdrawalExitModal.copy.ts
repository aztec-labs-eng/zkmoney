export default {
  walletLead: "This withdrawal has already been deducted from your Aztec balance. ",
  paylinkLead: "The link's money has already left Aztec. ",
  explainer:
    "All that's left is one Ethereum step that sends the money to the recipient, and you can send it yourself. You pay the network fee, the tip this withdrawal set aside for whoever sends it comes back to your wallet, and the money goes to the address the withdrawal already named, so nobody can redirect it. If a relayer gets there first, yours fails without moving anything and the withdrawal still finishes.",
  desktopExplainer:
    "All that's left is one Ethereum step that sends the money to the recipient, and you can send it yourself. You pay the network fee; the money, and the tip this withdrawal set aside for whoever sends it, go to the address the withdrawal already named, so nobody can redirect them. If a relayer gets there first, yours fails without moving anything and the withdrawal still finishes.",
  swapExplainer:
    "All that's left is one Ethereum step, and you can send it yourself. It releases the DAI to the swap escrow this withdrawal committed to, not to your recipient directly. The swap into your chosen token is a separate step a relayer runs once the escrow is funded, so the recipient is paid after that, not by this step.",
  releasedTo: "Released to",
  swappedTo: "Then swapped to",
  swappedFor: "{swap} for {recipient}",
  button: "Finalize this withdrawal",
  failed: "Finalization failed",
  releasedToEscrow:
    "{amount} released to the swap escrow. Your recipient is paid in {swap} once a relayer runs the swap.",
} as const
