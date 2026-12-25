/**
 * The words a user sees for each withdrawal phase, in one table that every surface reads: the
 * activity pill, the detail sheet and the live notification row. From the burn landing on Aztec
 * until the funds reach Ethereum the user sees one state,
 * "Releasing to Ethereum": the proof on Ethereum is never called "proven" or "finalized", words
 * that read as the proof the device makes.
 */
const releasing = {
  pill: "Releasing",
  status: "Releasing to Ethereum",
  live: "Releasing to Ethereum",
} as const

export default {
  phase: {
    submitting: {
      pill: "Pending",
      status: "Waiting for Aztec confirmation",
      live: "Waiting for Aztec confirmation",
      proving: "Proving privately",
    },
    l2_mined: releasing,
    awaiting_proven: releasing,
    finalizing_l1: releasing,
    swapping: { pill: "Swapping", status: "Waiting for the swap", live: "Swapping" },
    bridging: { pill: "Bridging", status: "Waiting for the bridge", live: "Bridging" },
    recoverable: { pill: "Needs recovery", status: "Needs recovery" },
    recovered: { pill: "Recovered", status: "Recovered" },
    done: { status: "Paid" },
    failed: { pill: "Failed", status: "Failed" },
  },
  /** A group whose gas went out and whose funds leg never followed. */
  fundsUnsent: "Money not sent",
} as const
