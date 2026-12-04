export default {
  /** What the user's phone shows of a credential request. */
  request: {
    name: "zk.money",
    purpose: "Verify your ID to use your Verified account",
  },
  /** The `issue` Operation's line, after its verb ("Verifying"). */
  summary: "your ID",
  // Proposed: the line of each background step that makes a verified deposit address ready.
  address: "Verified deposit address",
} as const
