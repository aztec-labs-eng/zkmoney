export default {
  paused: {
    title: "Sponsored payments paused",
    message: "Nothing was sent. Try again later.",
  },
  feesTooHigh: {
    title: "Network fees are too high",
    message:
      "Nothing was sent. Aztec network fees are too high right now. Your money is safe, and " +
      "you can try again when fees settle.",
    link: "How sponsored fees work",
  },
  exhausted: {
    title: "No sponsored payments left",
    message:
      "Nothing was sent. Your account has used up its sponsored allowance for now. " +
      "Settings shows when it renews.",
  },
} as const
