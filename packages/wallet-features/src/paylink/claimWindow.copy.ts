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
        "It was made before the latest zk.money upgrade and can't be claimed. The funds go back to the sender when they upgrade.",
    },
    // Proposed copy, pending review.
    unrecognized: {
      title: "This link can't be claimed",
      caption:
        "It holds a token zk.money doesn't recognize, so there's no money to receive. Ask the sender to send a new link.",
    },
  },
  status: {
    unclaimed: "Unclaimed",
    claimed: "Claimed",
    expired: "Expired",
    retired: "Retired",
    // Proposed copy, pending review.
    unrecognized: "Unrecognized",
  },
  readyAnyMoment: "Ready to claim any moment now",
  readyIn: "Ready to claim in {countdown}",
  readyInAbout: "Ready to claim in about {countdown}",
} as const
