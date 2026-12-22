const awaiting = { pill: "Waiting for deposit", status: "Waiting for deposit" } as const
const receiving = { pill: "Receiving", status: "Receiving", live: "Receiving" } as const
const crediting = {
  pill: "Updating balance",
  status: "Updating balance",
  live: "Updating balance",
} as const

export default {
  phase: {
    resolved: awaiting,
    funding: receiving,
    funded: receiving,
    broadcast: receiving,
    sweeping: receiving,
    pendingClaim: crediting,
    claimed: { status: "Completed" },
    recoverable: { pill: "Needs recovery", status: "Needs recovery" },
    recovered: { pill: "Recovered", status: "Recovered" },
    failed: { pill: "Deposit failed", status: "Deposit failed" },
  },
} as const
