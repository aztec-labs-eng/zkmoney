export default {
  bridging: {
    title: "Depositing your {coin}",
    line: "{amount} from {chain} to your private balance.",
    confirming: "Confirming on {chain}.",
    confirmingAbout: "Confirming on {chain}. About {minutes} min.",
    activity: "You can find it in Activity once it arrives.",
  },
  arriving: {
    line: "Your {amount} is confirmed and arriving as {landing}.",
    // Proposed copy, pending review: names what was sent while what lands is not known.
    lineUnpriced: "Your {amount} is confirmed and arriving.",
  },
  paying: {
    title: "Paying {payee}",
    line: "{amount} from {chain} to {payee}.",
  },
  failed: {
    expired: "Your {amount} didn't arrive in time. It's being returned to your wallet on {chain}.",
    refunded: "Your {amount} didn't arrive in time. It's back in your wallet on {chain}.",
    /** The bridge carried another token than the one sent, and refunds that one. */
    expiredAs:
      "Your {amount} didn't arrive in time. It's being returned as {returned} to your wallet on {chain}.",
    refundedAs:
      "Your {amount} didn't arrive in time. It's refunded as {returned} and back in your wallet on {chain}.",
    notSent: "Your deposit didn't go through. Your {amount} stayed in your wallet.",
  },
  // Proposed copy, pending review.
  investments: {
    line: "{amount} from {chain} to Investments.",
    arriving: "Arriving in Investments",
    chip: "In Investments",
    arrived: "It's in Investments.",
  },
  // Proposed copy, pending review: where it lands can't be read, so no place is named.
  unplaced: {
    line: "{amount} from {chain}.",
    arriving: "Arriving",
    chip: "Arrived",
    arrived: "It's ready to use.",
  },
} as const
