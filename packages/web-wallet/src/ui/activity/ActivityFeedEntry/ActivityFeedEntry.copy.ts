export default {
  // Proposed: a row's title names the other side.
  title: {
    paylink: "Paylink",
    // Proposed: a paid request link whose payer nothing names.
    someoneViaLink: "Someone via link",
    // Proposed: a split share paid from a crypto wallet, by whose share it is.
    share: "{name}'s share",
    vault: "{vault} vault",
    savings: "Savings",
  },
  // Proposed: which way a Savings move went, before its time or its time left.
  move: {
    movedFromWallet: "Moved from Wallet",
    movedToWallet: "Moved to Wallet",
    movingFromWallet: "Moving from Wallet",
    movingToWallet: "Moving to Wallet",
  },
  // Proposed: what an entry in flight, failed or waiting says in place of, or before, its time.
  status: {
    sending: "Sending…",
    receiving: "Receiving…",
    inProgress: "In progress",
    failed: "Failed",
    // Proposed: a deposit that waits on a manual sweep.
    sweepNeeded: "Ready to add",
  },
  withTime: "{status} · {time}",
  /** A request row's lead: who asked whom. */
  askedYou: "Asked you",
  youAsked: "You asked",
  ethereum: "Ethereum",
} as const
