export default {
  walletLead: "This withdrawal has already been deducted from your Aztec balance. ",
  paylinkLead: "The link's money has already left Aztec. ",
  explainer:
    "All that's left is one Ethereum step that sends the money to the recipient, and you can send it yourself. You pay the network fee, the tip this withdrawal set aside for whoever sends it comes back to your wallet, and the money goes to the address the withdrawal already named, so nobody can redirect it. If a relayer gets there first, yours fails without moving anything and the withdrawal still finishes.",
  /** The desktop helper page picks its account after the calldata is built, so the tip goes to the recipient. */
  desktopExplainer:
    "All that's left is one Ethereum step that sends the money to the recipient, and you can send it yourself. You pay the network fee; the money, and the tip this withdrawal set aside for whoever sends it, go to the address the withdrawal already named, so nobody can redirect them. If a relayer gets there first, yours fails without moving anything and the withdrawal still finishes.",
  /** A withdrawal that set no tip aside for whoever sends it. Proposed copy, pending review. */
  untippedExplainer:
    "All that's left is one Ethereum step that sends the money to the recipient, and you can send it yourself. You pay the network fee, and the money goes to the address the withdrawal already named, so nobody can redirect it. If a relayer gets there first, yours fails without moving anything and the withdrawal still finishes.",
  button: "Finalize this withdrawal",
  failed: "Finalization failed",
} as const
