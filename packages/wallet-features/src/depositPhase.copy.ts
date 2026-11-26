/**
 * The words a user sees for each deposit phase, in one table that every surface reads: the
 * activity pill, the detail sheet and the live notification row. From the funds leaving the
 * sender until they reach Aztec the deposit is Receiving; the claim that credits the balance is
 * Crediting.
 */
const awaiting = { pill: "Awaiting funds", status: "Awaiting funds" } as const
const receiving = { pill: "Receiving", status: "Receiving", live: "Receiving" } as const
const crediting = { pill: "Crediting", status: "Crediting", live: "Crediting" } as const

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
