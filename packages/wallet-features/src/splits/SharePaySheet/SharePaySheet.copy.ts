/**
 * A split share's pay sheet: the bell and Activity open it for a share the account was tagged in,
 * and a split's link opens it over Home for a signed-in payer.
 */
export default {
  balance: "Balance: {amount}",
  /** In place of Pay while the balance is short of the share. */
  addMoney: "Add money",
  paid: "You paid {amount}",
  seen: "{tag} will see your share of {note} as paid.",
  /** Proposed: a share with no note. */
  seenUntitled: "{tag} will see your share as paid.",
} as const
