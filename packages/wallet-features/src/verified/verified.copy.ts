export default {
  /** What the user's phone shows of a credential request. */
  request: {
    name: "zk.money",
    // Proposed copy, pending review.
    purpose: "Verify your ID to make verified deposits",
  },
  /** The `issue` Operation's line, after its verb ("Verifying"). */
  summary: "your ID",
} as const
