export default {
  charged: "Charged",
  nothing: "Nothing",
  // Proposed copy, pending review. The flow reaches these sheets only before any funding lands.
  funding: "Your funding",
  otherPlace: "Choose another place",
  cleanup: "Quick cleanup",
  closed: {
    title: "The passkey window was closed",
    lead: "No backup was saved and nothing was charged. Try again when you're ready.",
  },
  refused: {
    usePhone: "Use my phone instead",
    // Proposed copy, pending review.
    tooLong: {
      title: "This passkey can't be a backup",
      fix: "Its credential id is longer than the account can store. Use another passkey.",
    },
  },
  changed: {
    title: "Your passkeys changed on another device",
    lead: "Nothing was charged. Check your passkeys, then start again.",
    check: "Check my passkeys",
  },
  failed: {
    title: "We couldn't add your backup",
    lead: "Something went wrong on our side. Nothing was charged. Try again in a moment.",
    report: "Report a bug",
    // Proposed copy, pending review.
    sending: "Sending…",
    sent: "Report sent",
    unsent: "Couldn't send, try again",
  },
  fees: {
    title: "Network fees are high right now",
    lead: "Ethereum is busy, so a backup costs more than usual. Nothing was charged. Try again a bit later.",
  },
} as const
