export default {
  status: { failed: "Failed", needsRecovery: "Needs recovery" },
  /** The one state a move shows from its burn until the credit. */
  moving: { in: "Moving to Savings", out: "Moving to Main Account" },
  /** What the tray and the bell call a move while it sends. */
  summary: { in: "{amount} to Savings", out: "Savings to Main Account" },
} as const
