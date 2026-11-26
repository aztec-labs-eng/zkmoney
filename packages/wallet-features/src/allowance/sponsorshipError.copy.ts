export default {
  paused: {
    title: "Sponsored transactions paused",
    message: "This transaction was not sent. Please try again later.",
  },
  feesTooHigh: {
    title: "Network fees are too high",
    message:
      "This transaction was not sent. Aztec network fees are too high for transactions to go " +
      "through. Your funds are safe, and full functionality will be available when network fees " +
      "stabilize.",
    link: "How sponsored fees work",
  },
  exhausted: {
    title: "No sponsored transactions left",
    message:
      "This transaction was not sent: the account has no sponsored transactions left right " +
      "now. Settings > Sponsored transactions shows how the allowance renews.",
  },
} as const
