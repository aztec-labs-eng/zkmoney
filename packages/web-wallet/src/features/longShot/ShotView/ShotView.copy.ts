// Proposed copy, pending review.
export default {
  title: "Shot in progress",
  spinning: "Your {multiple} shot is live",
  // The proving state before the bet is sent.
  placing: "Locking your {multiple} shot…",
  placingNote: "You can leave this screen. Keep zk.money open until it's sent.",
  betLanding: "Bet sent — waiting for block…",
  finalBadge: "Final countdown",
  finalHint: "Hold your breath — drand draw incoming",
  revealingBadge: "Draw locked",
  revealingTitle: "Watch the needle…",
  stepLocked: "Bet locked",
  stepBeacon: "Drand beacon",
  stepReveal: "Reveal",
  terms: "Stake {stake} to win {payout} · 1 in {odds} ({percent})",
  tips: [
    "Aiming for the {percent} emerald zone — {stake} for {payout}.",
    "Waiting for the public drand beacon — nobody can peek or rig it.",
    "Hit the green slice and {payout} pays straight to your wallet.",
  ],
  warmupButton: "Warm-up spin (just for fun)",
  warmupHit: "Warm-up #{count}: HIT! Save that luck for the real draw.",
  warmupClose: "Warm-up #{count}: Missed by {gap}% — brutal warm-up.",
  warmupMiss: "Warm-up #{count}: Miss. ({hits} hits in {count})",
  close: "Close",
} as const
