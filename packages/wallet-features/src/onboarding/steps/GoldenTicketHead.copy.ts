const free = "Pick any name, free"
const openTicket = "Tap to open your ticket"

export default {
  golden: {
    badge: "Golden ticket",
    title: free,
    introLabel: "Open your golden ticket",
    introHint: openTicket,
  },
  paid: {
    badge: "Payment link",
    title: "Pick any name",
    introLabel: "Open your payment",
    introHint: "Tap to open your payment",
  },
  welcomeBack: {
    badge: "Welcome back",
    title: free,
    introLabel: "Claim your welcome back ticket",
    introHint: openTicket,
  },
  claim: "Claim @{tag} and {amount} {symbol}",
} as const
