export default {
  limits: {
    max: "Max per deposit",
    now: "Limit right now",
    fee: "Network fee",
    arrival: "Deposit arrival time",
    arrivalUnknown: "A few minutes",
    arrivalMinutes: "~{minutes} minutes",
    pending: "Checking…",
    unavailable: "Unavailable",
    unchecked: "Could not check",
    retry: "Retry",
  },
  // Proposed copy, pending review: the account renamed from Invest.
  wrapped: "{coin} sent to this address shows in Investments as {symbol}, less the network fee.",
  direct: "{coin} sent to this address shows in Investments, less the network fee.",
  capacityZero:
    "The network can't take a deposit right now. One sent now waits at this address until it can.",
  capacityUnknown:
    "We couldn't check what the network can take right now. A deposit sent now may wait at this address.",
} as const
