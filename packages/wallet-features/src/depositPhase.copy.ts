/**
 * The words a user sees for each deposit phase, in one table that every surface reads: the
 * activity pill, the detail sheet and the live notification row. From the funds leaving the
 * sender until they reach Aztec the deposit is Receiving; the claim that credits the balance is
 * Updating balance.
 */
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
