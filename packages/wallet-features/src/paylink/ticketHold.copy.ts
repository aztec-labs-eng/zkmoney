export default {
  renew:
    "The reservation for @{tag} needs a fresh quote before this payment can fund it. Refresh it on the registration page first.",
  submitted:
    "This payment is already claimed. @{tag} registers once the network sweeps the deposit.",
  funding: {
    uncovered: "This payment cannot cover the account deposit.",
    expired: "The reservation needs a fresh quote. Refresh it on the registration page first.",
    blocked: "This payment cannot fund the registration at its current price.",
    unpublished: "The registration's address is still being set up. Try again in a moment.",
  },
  fundingOther: "This payment cannot fund the registration right now.",
} as const
