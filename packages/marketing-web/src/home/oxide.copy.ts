export const oxide = {
  titleA: "Two locks on",
  titleB: "every payment",
  lede: "Oxide is an open-source security check from Aztec Labs. It adds a second lock to every payment, so a forged proof alone can’t move your money.",
  modeLabel: "Try a payment",
  modes: {
    real: "Real payment",
    forged: "Forged proof",
  },
  docs: "Read about Oxide",
  github: "Oxide on GitHub",
  locksLabel: "The two locks",
  locks: {
    aztec: "Aztec proof",
    oxide: "Oxide",
  },
  status: {
    pass: "Unlocked",
    fail: "Stays locked",
    wait: "Checking",
  },
  result: {
    sent: "Sent $50.00 to @maya",
    blocked: "No money moved",
    wait: "Checking the payment",
  },
} as const
