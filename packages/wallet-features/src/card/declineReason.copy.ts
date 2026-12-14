/** Why a card purchase was declined, in plain words. Proposed copy. */
export default {
  insufficient_funds: "Not enough available funds in your card vault.",
  per_txn_cap: "The purchase is above your per-purchase limit.",
  per_day_cap: "You reached your daily limit.",
  program_ceiling: "The purchase is above the card program's limit for 30 days.",
  card_locked: "Your card was locked.",
  card_inactive: "This card is not active.",
  exit_pending: "A withdrawal request is waiting, so purchases are paused.",
  shortfall: "You have an unpaid amount. Repay it to spend again.",
  restricted: "We cannot process this purchase.",
  system: "We could not check your funds in time. Try again.",
  provider: "The card provider or the card network declined this purchase.",
  unknown: "This purchase was declined.",
} as const
