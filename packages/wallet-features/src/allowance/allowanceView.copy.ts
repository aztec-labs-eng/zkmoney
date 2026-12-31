export default {
  period: {
    days: (n: number) => `${n} day${n === 1 ? "" : "s"}`,
    hours: (n: number) => `${n} hour${n === 1 ? "" : "s"}`,
    minutes: (n: number) => `${n} minute${n === 1 ? "" : "s"}`,
    seconds: (n: number) => `${n} second${n === 1 ? "" : "s"}`,
  },
  // Proposed copy, pending review.
  aztec: "AZTEC",
  doesNotRenew: "No sponsored payments left. This allowance does not renew.",
  row: {
    unavailable: "Unavailable",
    checking: "Checking…",
    notStarted: "Not started",
    // Proposed copy, pending review.
    left: (amount: string) => `${amount} left`,
  },
} as const
