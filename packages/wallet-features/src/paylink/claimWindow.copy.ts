export default {
  /** A link that can no longer be claimed has nothing else to offer: its message is the whole page. */
  closed: {
    claimed: {
      title: "This link is no longer available",
      caption: "It has already been claimed or cancelled by the sender.",
    },
    expired: { title: "This link has expired", caption: "Ask the sender to send a new link." },
    retired: {
      title: "This link has been retired",
      caption:
        "It was made before the latest zk.money upgrade and can't be claimed. The money goes back to the sender when they upgrade.",
    },
  },
  status: {
    unclaimed: "Unclaimed",
    claimed: "Claimed",
    expired: "Expired",
    retired: "Retired",
  },
  notClaimableYetTitle: "Not claimable yet",
  notClaimableYet: "This link isn't claimable yet. Try again in a moment.",
  windowClosedTitle: "Window closed",
  windowClosed:
    "The window for this action has closed. Refresh the link to see what it offers now.",
  readyAnyMoment: "Ready to claim any moment now",
  readyIn: "Ready to claim in {countdown}",
  readyInAbout: "Ready to claim in about {countdown}",
} as const
