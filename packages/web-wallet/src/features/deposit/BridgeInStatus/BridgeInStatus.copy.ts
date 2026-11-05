export default {
  waiting: {
    bridgeBody: "Approved in your wallet. From {route} → your private balance.",
    route: "{from} → {to}",
    bridging: "Bridging · step 1 of 2",
    bridgeLeft: "{amount} left {place} · on its way to {network}",
  },
  arrived: {
    bridgedTitle: "{amount} bridged",
  },
  paying: {
    title: "Paying @{payee}",
    body: "Approved in your wallet. From {route} → @{payee}.",
    arrivedBody: "Your funds reached {network} and are on their way to @{payee}.",
    status: "On its way to @{payee}",
    note: "You can close this screen. The payment will reach @{payee} shortly.",
    retryNote: "Try again, or pay from a wallet on {network}.",
  },
  failed: {
    expired:
      "The bridge didn't deliver your {amount} in time. It's being returned to your wallet on {network}.",
    timedOut: "The bridge timed out · no fee charged",
    refunded: "Your {amount} is back in your wallet on {network}.",
    retryNote: "Try again, or deposit on {network} with a one-time address.",
    notSentTitle: "Bridge didn't go through",
    notSent: "The transaction didn't go through · your {amount} stayed in your wallet",
  },
} as const
