export default {
  bridging: {
    title: "Bridging your {coin}",
    line: "{amount} from {chain} to your private funds.",
  },
  arriving: {
    title: "Arriving in your private funds",
    chip: "Arriving",
    line: "Your {amount} reached {network} as ≈ {landing}.",
    note: "You can close this. We'll notify you when it arrives.",
  },
  arrived: {
    chip: "In your private funds",
    line: "It's in your private funds and ready to use.",
    note: "You can find it in {activity}.",
    activity: "Activity",
    done: "Done",
  },
  about: "About {minutes} min.",
  confirming: "Confirming on {network}. You can find it in Activity once it arrives.",
  chipAbout: "{chip} · about {minutes} min",
  paying: {
    title: "Paying @{payee}",
    line: "{amount} from {chain} to @{payee}.",
    status: "On its way to @{payee}",
    note: "You can close this screen. The payment will reach @{payee} shortly.",
  },
  failed: {
    expired:
      "The bridge didn't deliver your {amount} in time. It's being returned to your wallet on {chain}.",
    refunded:
      "The bridge didn't deliver your {amount} in time. It's back in your wallet on {chain}.",
    notSent: "The transaction didn't go through. Your {amount} stayed in your wallet.",
  },
} as const
