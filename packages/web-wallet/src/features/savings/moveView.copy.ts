export default {
  status: { failed: "Failed", needsRecovery: "Needs recovery" },
  /** The one state a move shows from its burn until the credit, by the holding's kind. */
  moving: {
    yield: { in: "Moving to Savings", out: "Moving to Main Account" },
    spot: { in: "Moving to Invest", out: "Moving to Main Account" },
  },
  /** What the tray and the bell call a move while it sends. */
  summary: {
    yield: { in: "{amount} to Savings", out: "Savings to Main Account" },
    spot: { in: "{amount} to Invest", out: "Invest to Main Account" },
  },
} as const
