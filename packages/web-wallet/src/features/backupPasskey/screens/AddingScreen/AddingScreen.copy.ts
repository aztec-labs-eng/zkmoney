export default {
  title: "Adding your backup",
  lead: "This can take up to {minutes} min. Go ahead and close the tab. We'll keep working on it.",
  // Proposed: while the payment lands, before the add's clock starts.
  leadUntimed: "Go ahead and close the tab. We'll keep working on it.",
  landing: "Your payment is on its way",
  left: "About {minutes} min left",
  // Proposed: past the quoted time, before the add counts as delayed.
  almost: "Almost done",
  close: "Close",
  tryAgain: "Try again",
  delayed: {
    title: "This is taking longer than usual",
    // Proposed: the design names the balance ("Your $98.80 is safe"), which the sheet doesn't read.
    lead: "The network is slow right now. Your funds are safe, and we'll keep trying.",
    cancel: "Can I cancel?",
    cancelValue: "Not after paying",
    checkAgain: "Check again",
  },
} as const
