export default {
  // Proposed: a row's title names the other side.
  title: {
    paylink: "Paylink",
    vault: "{vault} vault",
    savings: "Savings",
  },
  // Proposed: which way a Savings move went, before its time or its time left.
  move: {
    movedFromWallet: "Moved from Wallet",
    movedToWallet: "Moved to Wallet",
    movingFromWallet: "Moving from Wallet",
    movingToWallet: "Moving to Wallet",
    // Proposed: a switch from one vault to another, titled by the vault it lands in.
    switchingFrom: "Switching from {vault}",
    switchedFrom: "Switched from {vault}",
  },
  // Proposed: what an entry in flight, failed or waiting says in place of, or before, its time.
  status: {
    sending: "Sending…",
    receiving: "Receiving…",
    inProgress: "In progress",
    failed: "Failed",
    // Proposed: a deposit that waits on a manual sweep.
    sweepNeeded: "Sweep needed",
  },
  withTime: "{status} · {time}",
  ethereum: "Ethereum",
} as const
