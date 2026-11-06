export default {
  /** `recovered` is proposed: the funds went back to an L1 address before the route ran. */
  status: { failed: "Failed", needsRecovery: "Needs recovery", recovered: "Recovered" },
} as const
