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
  fundsUnsent: "Money not sent",
} as const
