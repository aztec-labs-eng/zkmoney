export default {
  account: "Savings",
  title: { in: "Add to Savings", out: "Move to Main Account" },
  /** Proposed. */
  holding: "Savings vault",
  governedBy: "Savings is governed by zk.money's ",
  moving: { in: "Moving to Savings", out: "Moving to Main Account" },
  summary: { in: "{amount} to Savings", out: "Savings to Main Account" },
  row: { in: "To Savings", out: "From Savings" },
  rate: {
    apy: "Current APY {apy}.",
    unavailable: "Rate unavailable",
    payback: "At {apy} APY it takes about {time} to earn back the {fee} fee to move to savings.",
  },
} as const
